/**
 * Server-side PDF tools (Batch C): qpdf (Repair, Protect, Unlock) and LibreOffice headless
 * (Word / Excel to PDF). Files live in a private job folder and are deleted right after the reply.
 *
 * LibreOffice runs through deploy/host/rb-office-convert (installed as /usr/local/bin/rb-office-convert,
 * allowed via sudoers): a transient systemd unit as the low-privilege "rbconv" user, no network,
 * memory cap and a hard timeout. Only one conversion runs at a time; a short queue waits.
 * Passwords never reach the process list: qpdf reads them from 0600 files (@argfile / --password-file).
 * BUG-1625: job folders left behind by a crash, restart or timeout are swept at startup and every
 * 5 minutes (older than 10 minutes); folders still owned by "rbconv" are removed through the wrapper.
 */
import { spawn } from "node:child_process";
import { randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { ServiceError, callServiceToFile, officeService, type RemoteService } from "./serviceClient";

export class PdfServerError extends Error {
  status: number;
  code: string;
  constructor(status: number, code: string, message: string) {
    super(message);
    this.status = status;
    this.code = code;
  }
}

export const pdfServerCfg = {
  workDir: process.env.PDF_WORK_DIR || (existsSync("/var/lib/rb-pdf") ? "/var/lib/rb-pdf" : path.join(os.tmpdir(), "rb-pdf")),
  qpdf: process.env.PDF_QPDF_BIN || "/usr/bin/qpdf",
  soffice: process.env.PDF_SOFFICE_BIN || "/usr/bin/soffice",
  /** Root-owned wrapper (sudo -n). Empty = run soffice directly (local development only). */
  officeWrapper: process.env.PDF_OFFICE_WRAPPER ?? "/usr/local/bin/rb-office-convert",
  officeTimeoutMs: Number(process.env.PDF_OFFICE_TIMEOUT_MS) || 120_000,
  /** Node waits this long for the wrapper (its own hard limit is 130 s + chown-back), so it is never killed first. */
  officeWrapperTimeoutMs: Number(process.env.PDF_OFFICE_WRAPPER_TIMEOUT_MS) || 150_000,
  /** Job folders older than this are removed by the sweeper. */
  sweepAgeMs: Number(process.env.PDF_SWEEP_AGE_MS) || 10 * 60_000,
  qpdfTimeoutMs: Number(process.env.PDF_QPDF_TIMEOUT_MS) || 60_000,
  /**
   * BUG-1624: qpdf runs under prlimit (no root, no systemd change): address space, size of any file
   * it writes, CPU seconds and open files are capped, so a decompression bomb dies instead of
   * filling RAM or disk. Empty PDF_PRLIMIT_BIN = no caps (local development without util-linux).
   */
  prlimit: process.env.PDF_PRLIMIT_BIN ?? "/usr/bin/prlimit",
  qpdfMemMb: Number(process.env.PDF_QPDF_MEM_MB) || 768,
  /** Largest result any server tool may return (also the qpdf file-size cap). */
  outMaxMb: Number(process.env.PDF_SERVER_OUT_MAX_MB) || 200,
  maxQueue: Number(process.env.PDF_SERVER_MAX_QUEUE) || 6,
};

export function serverToolsReady(): { qpdf: boolean; office: boolean } {
  const wrapperOk = !pdfServerCfg.officeWrapper || existsSync(pdfServerCfg.officeWrapper);
  // Slim backend: with OFFICE_URL the office runner converts, so no local soffice is needed.
  const office = officeService() ? true : existsSync(pdfServerCfg.soffice) && wrapperOk;
  return { qpdf: existsSync(pdfServerCfg.qpdf), office };
}

/**
 * Tiny FIFO semaphore (one per engine). BUG-1621: a job waits at most `maxWaitMs` for its turn, so
 * queue time + run time stays under the nginx timeout (180 s); otherwise 503 PDF_BUSY (not counted).
 */
function lane(concurrency: number, maxWaitMs: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    get size() {
      return active + waiting.length;
    },
    async run<T>(job: () => Promise<T>): Promise<T> {
      if (active + waiting.length >= concurrency + pdfServerCfg.maxQueue) {
        throw new PdfServerError(503, "PDF_BUSY", "The converter is busy right now. Please try again in a minute.");
      }
      if (active >= concurrency) {
        let wake!: () => void;
        const turn = new Promise<void>((r) => (wake = r));
        waiting.push(wake);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), maxWaitMs)));
        const first = await Promise.race([turn.then(() => "turn" as const), late]);
        clearTimeout(timer);
        if (first === "late") {
          const i = waiting.indexOf(wake);
          if (i >= 0) waiting.splice(i, 1);
          else waiting.shift()?.(); // woken at the same moment: pass the turn on
          throw new PdfServerError(503, "PDF_BUSY", "The converter is busy right now. Please try again in a minute.");
        }
      }
      active++;
      try {
        return await job();
      } finally {
        active--;
        waiting.shift()?.();
      }
    },
  };
}
const officeLane = lane(1, Number(process.env.PDF_OFFICE_MAX_WAIT_MS) || 25_000);
const qpdfLane = lane(2, Number(process.env.PDF_QPDF_MAX_WAIT_MS) || 60_000);

export async function newJobDir(): Promise<string> {
  await fs.mkdir(pdfServerCfg.workDir, { recursive: true, mode: 0o711 });
  const dir = path.join(pdfServerCfg.workDir, `j${Date.now().toString(36)}-${randomBytes(6).toString("hex")}`);
  await fs.mkdir(dir, { mode: 0o700 });
  return dir;
}

const JOB_RE = /^j[a-z0-9]+-[a-f0-9]{12}$/;
type Log = { warn: (o: object, msg: string) => void; info?: (o: object, msg: string) => void };
let log: Log = { warn: (o, msg) => console.warn(msg, o) };

/** Deletes a job folder. If it is still owned by the conversion user (EACCES), asks the root wrapper. */
export async function removeJobDir(dir: string) {
  const root = pdfServerCfg.workDir + path.sep;
  if (!dir.startsWith(root) || !JOB_RE.test(path.basename(dir)) || path.dirname(dir) !== pdfServerCfg.workDir) return;
  try {
    await fs.rm(dir, { recursive: true, force: true });
  } catch (e) {
    const code = (e as { code?: string }).code;
    const w = pdfServerCfg.officeWrapper;
    if ((code === "EACCES" || code === "EPERM") && w && existsSync(w)) {
      const r = await run("/usr/bin/sudo", ["-n", w, "--remove", dir], 30_000).catch((err) => ({ code: -1, out: String(err) }));
      if (r.code === 0 && !existsSync(dir)) return;
      log.warn({ dir: path.basename(dir), code, wrapper: r.code }, "pdf job folder could not be removed");
      return;
    }
    log.warn({ dir: path.basename(dir), code }, "pdf job folder could not be removed");
  }
}

/** Removes job folders older than `sweepAgeMs` (left by a crash, restart or timeout). Returns how many. */
export async function sweepJobDirs(now = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(pdfServerCfg.workDir);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names) {
    if (!JOB_RE.test(name)) continue;
    const dir = path.join(pdfServerCfg.workDir, name);
    const st = await fs.lstat(dir).catch(() => null);
    if (!st || !st.isDirectory() || now - st.mtimeMs < pdfServerCfg.sweepAgeMs) continue;
    await removeJobDir(dir);
    if (!existsSync(dir)) n++;
  }
  return n;
}

let sweeper: NodeJS.Timeout | null = null;
/** Startup sweep plus one every 5 minutes. */
export function startJobSweeper(logger?: Log, everyMs = 5 * 60_000): () => void {
  if (logger) log = logger;
  const tick = () =>
    sweepJobDirs()
      .then((n) => {
        if (n) log.info?.({ removed: n }, "pdf job folders swept");
      })
      .catch((e) => log.warn({ err: String(e) }, "pdf job sweep failed"));
  void tick();
  if (sweeper) clearInterval(sweeper);
  sweeper = setInterval(tick, everyMs);
  sweeper.unref();
  return () => {
    if (sweeper) clearInterval(sweeper);
    sweeper = null;
  };
}

function run(cmd: string, args: string[], timeoutMs: number, cwd?: string): Promise<{ code: number | null; out: string; signal?: NodeJS.Signals | null }> {
  return new Promise((resolve, reject) => {
    const child = spawn(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", HOME: cwd || os.tmpdir() } });
    let out = "";
    const add = (b: Buffer) => {
      if (out.length < 8000) out += b.toString("utf8");
    };
    child.stdout.on("data", add);
    child.stderr.on("data", add);
    const t = setTimeout(() => child.kill("SIGKILL"), timeoutMs);
    child.on("error", (e) => {
      clearTimeout(t);
      reject(e);
    });
    child.on("close", (code, signal) => {
      clearTimeout(t);
      resolve({ code, out, signal });
    });
  });
}

async function writePrivate(file: string, text: string) {
  await fs.writeFile(file, text, { mode: 0o600 });
}

/** BUG-1628: "%PDF-" at the start (a UTF-8 BOM or whitespace before it is fine). */
export const PDF_MAGIC = (b: Buffer) => /^(?:\xef\xbb\xbf)?[\s\0]{0,64}%PDF-/.test(b.subarray(0, 80).toString("latin1"));
/** Repair also accepts a header further in (junk before it is one of the things it fixes). */
const PDF_MAGIC_REPAIR = (b: Buffer) => b.subarray(0, 1024).includes(Buffer.from("%PDF-"));

export async function sniff(file: string): Promise<Buffer> {
  const fh = await fs.open(file, "r");
  try {
    const buf = Buffer.alloc(2048);
    const { bytesRead } = await fh.read(buf, 0, 2048, 0);
    return buf.subarray(0, bytesRead);
  } finally {
    await fh.close();
  }
}

// ---------------------------------------------------------------- qpdf

/** BUG-1624: prlimit arguments for one qpdf run (exported for tests). */
export function qpdfLimits(): string[] {
  const c = pdfServerCfg;
  return [
    `--as=${c.qpdfMemMb * 1024 * 1024}`,
    `--fsize=${c.outMaxMb * 1024 * 1024}`,
    `--cpu=${Math.ceil(c.qpdfTimeoutMs / 1000)}`,
    "--nofile=64",
    "--core=0",
  ];
}

const TOO_BIG = () => new PdfServerError(422, "PDF_TOO_COMPLEX", "This PDF grows too large when it is processed, so the server stopped. Try a smaller or simpler file.");

async function qpdf(dir: string, args: string[]): Promise<{ code: number | null; out: string }> {
  const c = pdfServerCfg;
  const limited = !!c.prlimit && existsSync(c.prlimit);
  const r = await qpdfLane.run(() => (limited ? run(c.prlimit, [...qpdfLimits(), "--", c.qpdf, ...args], c.qpdfTimeoutMs, dir) : run(c.qpdf, args, c.qpdfTimeoutMs, dir)));
  // SIGXFSZ: output over the size cap; SIGXCPU / SIGKILL: CPU cap or timeout; bad_alloc: memory cap
  if (r.signal === "SIGXFSZ" || r.signal === "SIGXCPU" || r.signal === "SIGKILL" || /bad_alloc|out of memory|File too large/i.test(r.out)) {
    await fs.rm(path.join(dir, "out.pdf"), { force: true });
    throw TOO_BIG();
  }
  return r;
}

/** BUG-1624: refuse a result over the output cap (checked before anything reads it). */
export async function checkOutput(file: string): Promise<number> {
  const { size } = await fs.stat(file);
  if (size > pdfServerCfg.outMaxMb * 1024 * 1024) throw TOO_BIG();
  return size;
}

const okQpdf = (code: number | null) => code === 0 || code === 3; // 3 = success with warnings

/** BUG-1880: qpdf 12 can exit 0 on a truncated file and still write a broken PDF (no /Root, or a trailer that needs rebuilding again).
 * Keep the output only if it opens without xref recovery, has pages and passes --check (same rule on qpdf 11 and 12). */
const STILL_DAMAGED = /file is damaged|reconstruct|unable to find/i;
async function repairedOk(dir: string, out: string): Promise<boolean> {
  if (!existsSync(out)) return false;
  const n = await qpdf(dir, ["--show-npages", "--", out]);
  if (!okQpdf(n.code) || STILL_DAMAGED.test(n.out) || !(Number(/^\s*(\d+)\s*$/m.exec(n.out)?.[1]) > 0)) return false;
  const c = await qpdf(dir, ["--check", "--", out]);
  return okQpdf(c.code) && !STILL_DAMAGED.test(c.out);
}

export async function repairPdf(dir: string, input: string): Promise<string> {
  const head = await sniff(input);
  if (!PDF_MAGIC_REPAIR(head)) throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF, so it cannot be repaired.");
  const out = path.join(dir, "out.pdf");
  await fs.rm(out, { force: true });
  let r = await qpdf(dir, ["--warning-exit-0", "--object-streams=generate", "--", input, out]);
  if (!okQpdf(r.code) && /password|encrypt/i.test(r.out)) throw new PdfServerError(422, "ENCRYPTED", "This PDF is password-protected. Unlock it first, then repair it.");
  if (!okQpdf(r.code) || !(await repairedOk(dir, out))) {
    // Second try: rebuild without object streams (helps with broken streams).
    await fs.rm(out, { force: true });
    r = await qpdf(dir, ["--warning-exit-0", "--decode-level=generalized", "--object-streams=disable", "--", input, out]);
  }
  if (!okQpdf(r.code) || !(await repairedOk(dir, out))) {
    await fs.rm(out, { force: true });
    throw new PdfServerError(422, "REPAIR_FAILED", "This PDF is damaged beyond repair.");
  }
  return out;
}

/** BUG-1681: comments / forms / assembly can be allowed separately from other edits (default: follow allowEdit). */
export type ProtectOptions = { password: string; ownerPassword?: string; allowPrint: boolean; allowCopy: boolean; allowEdit: boolean; allowComments?: boolean; allowForms?: boolean; allowAssemble?: boolean };
/** BUG-1733: AES-256 (R6) uses at most 127 UTF-8 bytes of a password; a longer one makes a file nobody can open. */
export const PDF_PASSWORD_MAX = 127;
export const pdfPasswordTooLong = (pw: string) => Buffer.byteLength(pw, "utf8") > PDF_PASSWORD_MAX;

export async function protectPdf(dir: string, input: string, o: ProtectOptions): Promise<string> {
  if (!PDF_MAGIC(await sniff(input))) throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF.");
  const out = path.join(dir, "out.pdf");
  const owner = o.ownerPassword || randomBytes(18).toString("base64url");
  const args = [
    "--encrypt",
    `--user-password=${o.password}`,
    `--owner-password=${owner}`,
    "--bits=256",
    `--print=${o.allowPrint ? "full" : "none"}`,
    `--extract=${o.allowCopy ? "y" : "n"}`,
    `--modify-other=${o.allowEdit ? "y" : "n"}`,
    `--annotate=${(o.allowComments ?? o.allowEdit) ? "y" : "n"}`,
    `--form=${(o.allowForms ?? o.allowEdit) ? "y" : "n"}`,
    `--assemble=${(o.allowAssemble ?? o.allowEdit) ? "y" : "n"}`,
    "--",
    input,
    out,
  ];
  // @argfile: one argument per line, so the password never shows up in `ps`.
  const argFile = path.join(dir, "args.txt");
  if (args.some((a) => /[\r\n]/.test(a))) throw new PdfServerError(400, "BAD_PASSWORD", "Passwords cannot contain line breaks.");
  await writePrivate(argFile, args.join("\n"));
  const r = await qpdf(dir, [`@${argFile}`]);
  await fs.rm(argFile, { force: true });
  if (!okQpdf(r.code) && /password|encrypt/i.test(r.out)) throw new PdfServerError(422, "ENCRYPTED", "This PDF already has a password. Unlock it first.");
  if (!okQpdf(r.code) || !existsSync(out)) throw new PdfServerError(422, "PROTECT_FAILED", "This PDF could not be protected. It may be damaged; try Repair PDF first.");
  return out;
}

export async function unlockPdf(dir: string, input: string, password: string): Promise<{ file: string; wasLocked: boolean }> {
  if (!PDF_MAGIC(await sniff(input))) throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF.");
  const check = await qpdf(dir, ["--is-encrypted", input]);
  const wasLocked = check.code === 0;
  const out = path.join(dir, "out.pdf");
  const pwFile = path.join(dir, "pw.txt");
  await writePrivate(pwFile, password);
  const r = await qpdf(dir, [`--password-file=${pwFile}`, "--decrypt", "--warning-exit-0", "--", input, out]);
  await fs.rm(pwFile, { force: true });
  if (!okQpdf(r.code)) {
    if (/invalid password/i.test(r.out)) throw new PdfServerError(400, "WRONG_PASSWORD", password ? "That password is not correct." : "This PDF needs its password to open. Type it and try again.");
    throw new PdfServerError(422, "UNLOCK_FAILED", "This PDF could not be unlocked.");
  }
  return { file: out, wasLocked };
}

// ---------------------------------------------------------------- LibreOffice

export const OFFICE_EXT: Record<"word-to-pdf" | "excel-to-pdf", string[]> = {
  "word-to-pdf": ["doc", "docx", "odt", "rtf", "txt"],
  "excel-to-pdf": ["xls", "xlsx", "ods", "csv"],
};

/** Checks the file really is what its extension says (ZIP / OLE / RTF / text). */
export function officeMagicOk(ext: string, head: Buffer): boolean {
  const zip = head[0] === 0x50 && head[1] === 0x4b;
  const ole = head.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
  if (["docx", "xlsx", "odt", "ods"].includes(ext)) return zip;
  if (["doc", "xls"].includes(ext)) return ole;
  if (ext === "rtf") return head.subarray(0, 5).toString("latin1") === "{\\rtf";
  if (ext === "txt" || ext === "csv") return !head.includes(0);
  return false;
}

/** Office runner codes -> the same errors (and words) the local conversion gives. */
const OFFICE_REMOTE_ERRORS: Record<string, [number, string]> = {
  CONVERT_TIMEOUT: [422, "This file took too long to convert. Try a smaller file."],
  ENCRYPTED: [422, "This file is password-protected. Remove the password in Office first."],
  CONVERT_FAILED: [422, "This file could not be converted. It may be damaged or password-protected."],
  UNSUPPORTED_FORMAT: [415, "This file does not look like the type its name says."],
  EMPTY_FILE: [422, "The file is empty."],
  PDF_BUSY: [503, "The converter is busy right now. Please try again in a minute."],
};

/** Slim backend: Word / Excel to PDF in the office runner (OFFICE_URL). Writes the PDF to out. */
async function officeRemote(service: RemoteService, input: string, out: string): Promise<void> {
  const ext = path.extname(input).slice(1).toLowerCase();
  try {
    await callServiceToFile(
      {
        service,
        path: "/v1/convert",
        body: await fs.readFile(input),
        contentType: "application/octet-stream",
        headers: { "x-file-ext": ext },
        maxBytes: pdfServerCfg.outMaxMb * 1024 * 1024,
      },
      out
    );
  } catch (err) {
    if (!(err instanceof ServiceError)) throw err;
    if (err.code === "SERVICE_TIMEOUT") throw new PdfServerError(422, "CONVERT_TIMEOUT", OFFICE_REMOTE_ERRORS.CONVERT_TIMEOUT[1]);
    if (err.code === "RESPONSE_TOO_LARGE" || err.code === "OUTPUT_TOO_LARGE") throw TOO_BIG();
    const known = OFFICE_REMOTE_ERRORS[err.code];
    if (known) throw new PdfServerError(known[0], err.code, known[1]);
    log.warn({ code: err.code, status: err.status }, "office runner call failed");
    throw new PdfServerError(503, "CONVERTER_UNAVAILABLE", "The converter is not available right now. Please try again in a minute.");
  }
}

export async function officeToPdf(dir: string, input: string): Promise<string> {
  const outDir = path.join(dir, "out");
  await fs.mkdir(outDir, { mode: 0o700 });
  const remote = officeService();
  if (remote) {
    const remoteOut = path.join(outDir, path.parse(input).name + ".pdf");
    await officeLane.run(() => officeRemote(remote, input, remoteOut));
    return remoteOut;
  }
  const w = pdfServerCfg.officeWrapper;
  const r = await officeLane.run(() =>
    w
      ? run("/usr/bin/sudo", ["-n", w, dir, path.basename(input)], pdfServerCfg.officeWrapperTimeoutMs)
      : run(
          pdfServerCfg.soffice,
          ["--headless", "--norestore", "--nolockcheck", "--nodefault", `-env:UserInstallation=file://${path.join(dir, "profile")}`, "--convert-to", "pdf", "--outdir", outDir, input],
          pdfServerCfg.officeTimeoutMs,
          dir
        )
  );
  const out = path.join(outDir, `${path.parse(input).name}.pdf`);
  if (!existsSync(out)) {
    if (/timed out|timeout|RuntimeMaxSec|Killed/i.test(r.out) || r.code === 137) throw new PdfServerError(422, "CONVERT_TIMEOUT", "This file took too long to convert. Try a smaller file.");
    if (/password/i.test(r.out)) throw new PdfServerError(422, "ENCRYPTED", "This file is password-protected. Remove the password in Office first.");
    throw new PdfServerError(422, "CONVERT_FAILED", "This file could not be converted. It may be damaged or password-protected.");
  }
  return out;
}

export function busyLanes() {
  return { office: officeLane.size, qpdf: qpdfLane.size };
}
export const qpdfForTest = qpdf;
