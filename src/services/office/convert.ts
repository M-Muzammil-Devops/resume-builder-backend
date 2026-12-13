/**
 * Slim backend (Phase 2): hardened LibreOffice conversion for the office runner.
 * Same protections as deploy/host/rb-office-convert, minus systemd (the container gives the rest):
 * - private 0700 job folder per file, fixed input name, deleted after the reply
 * - profile with link/field updates on load and macros switched off
 * - HOME/TMPDIR inside the job folder, minimal environment, no shell
 * - hard timeout that kills the whole process group; optional prlimit caps (CPU, file size, files)
 * - output must be a real PDF under the size cap
 * Network isolation, read-only root, non-root user and memory cap come from the container (DevOps).
 */
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { OFFICE_EXT, officeMagicOk } from "../../lib/pdfServer";

export const OFFICE_EXTS = [...OFFICE_EXT["word-to-pdf"], ...OFFICE_EXT["excel-to-pdf"]];

export class ConvertError extends Error {
  constructor(public readonly status: number, public readonly code: string, message: string) {
    super(message);
    this.name = "ConvertError";
  }
}

export type ConvertConfig = {
  soffice: string;
  workDir: string;
  timeoutMs: number;
  maxOutputBytes: number;
  /** "" = no prlimit caps. */
  prlimit: string;
  cpuSeconds: number;
};

const PROFILE = [
  '<?xml version="1.0" encoding="UTF-8"?>',
  '<oor:items xmlns:oor="http://openoffice.org/2001/registry" xmlns:xs="http://www.w3.org/2001/XMLSchema" xmlns:xsi="http://www.w3.org/2001/XMLSchema-instance">',
  '<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>0</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Writer/Content/Update"><prop oor:name="Field" oor:op="fuse"><value>false</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Calc/Content/Update"><prop oor:name="Link" oor:op="fuse"><value>1</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="MacroSecurityLevel" oor:op="fuse"><value>3</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="DisableMacrosExecution" oor:op="fuse"><value>true</value></prop></item>',
  '<item oor:path="/org.openoffice.Office.Common/Security/Scripting"><prop oor:name="BlockUntrustedRefererLinks" oor:op="fuse"><value>true</value></prop></item>',
  "</oor:items>",
  "",
].join("\n");

const JOB_PREFIX = "oj-";

export async function newOfficeJob(workDir: string): Promise<string> {
  await fs.mkdir(workDir, { recursive: true, mode: 0o700 });
  return fs.mkdtemp(path.join(workDir, JOB_PREFIX));
}

/** Removes a job folder (only folders this runner created under workDir). */
export async function removeOfficeJob(workDir: string, dir: string) {
  if (path.dirname(dir) !== path.resolve(workDir) || !path.basename(dir).startsWith(JOB_PREFIX)) return;
  await fs.rm(dir, { recursive: true, force: true }).catch(() => undefined);
}

/** Job folders older than ageMs (left by a crash). Returns how many were removed. */
export async function sweepOfficeJobs(workDir: string, ageMs: number, now = Date.now()): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(workDir);
  } catch {
    return 0;
  }
  let n = 0;
  for (const name of names) {
    if (!name.startsWith(JOB_PREFIX)) continue;
    const dir = path.join(workDir, name);
    try {
      const st = await fs.stat(dir);
      if (now - st.mtimeMs > ageMs) {
        await fs.rm(dir, { recursive: true, force: true });
        n++;
      }
    } catch {
      /* gone already */
    }
  }
  return n;
}

const children = new Set<number>();

/** Kills every running conversion (soffice and its helpers) in its own process group. */
export function killOfficeProcesses(): number {
  let n = 0;
  for (const pid of children) {
    try {
      process.kill(-pid, "SIGKILL");
      n++;
    } catch {
      /* already gone */
    }
  }
  children.clear();
  return n;
}

function runCapped(cmd: string, args: string[], dir: string, timeoutMs: number): Promise<{ code: number | null; out: string; timedOut: boolean }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd: dir,
      detached: true, // own process group: the timeout kills soffice and its helpers
      stdio: ["ignore", "pipe", "pipe"],
      env: { HOME: path.join(dir, "home"), TMPDIR: path.join(dir, "tmp"), LANG: "C.UTF-8", SAL_USE_VCLPLUGIN: "svp", PATH: "/usr/local/bin:/usr/bin:/bin" },
    });
    if (child.pid) children.add(child.pid);
    let out = "";
    let timedOut = false;
    const keep = (b: Buffer) => {
      if (out.length < 8192) out += b.toString("utf8");
    };
    child.stdout?.on("data", keep);
    child.stderr?.on("data", keep);
    const timer = setTimeout(() => {
      timedOut = true;
      try {
        if (child.pid) process.kill(-child.pid, "SIGKILL");
      } catch {
        child.kill("SIGKILL");
      }
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      resolve({ code: -1, out: String(err), timedOut });
    });
    child.on("close", (code) => {
      if (child.pid) children.delete(child.pid);
      clearTimeout(timer);
      resolve({ code, out, timedOut });
    });
  });
}

/** Converts one file inside dir; returns the PDF path. Throws ConvertError with the API's codes. */
export async function convertInJob(cfg: ConvertConfig, dir: string, input: Buffer, ext: string): Promise<{ file: string; size: number }> {
  if (!OFFICE_EXTS.includes(ext)) throw new ConvertError(415, "UNSUPPORTED_FORMAT", "This file type is not supported.");
  if (!input.length) throw new ConvertError(422, "EMPTY_FILE", "The file is empty.");
  if (!officeMagicOk(ext, input.subarray(0, 8))) throw new ConvertError(415, "UNSUPPORTED_FORMAT", "This file does not look like the type its name says.");
  const outDir = path.join(dir, "out");
  await fs.mkdir(outDir, { mode: 0o700 });
  await fs.mkdir(path.join(dir, "home", "lo", "user"), { recursive: true, mode: 0o700 });
  await fs.mkdir(path.join(dir, "tmp"), { mode: 0o700 });
  await fs.writeFile(path.join(dir, "home", "lo", "user", "registrymodifications.xcu"), PROFILE, { mode: 0o600 });
  const inputFile = path.join(dir, "input." + ext);
  await fs.writeFile(inputFile, input, { mode: 0o600, flag: "wx" });
  const soffice = [
    "--headless", "--norestore", "--nolockcheck", "--nodefault", "--nologo", "--nofirststartwizard",
    "-env:UserInstallation=file://" + path.join(dir, "home", "lo"),
    "--convert-to", "pdf", "--outdir", outDir, inputFile,
  ];
  const useLimit = Boolean(cfg.prlimit) && existsSync(cfg.prlimit);
  const r = useLimit
    ? await runCapped(cfg.prlimit, ["--cpu=" + cfg.cpuSeconds, "--fsize=" + cfg.maxOutputBytes, "--nofile=1024", "--", cfg.soffice, ...soffice], dir, cfg.timeoutMs)
    : await runCapped(cfg.soffice, soffice, dir, cfg.timeoutMs);
  const file = path.join(outDir, "input.pdf");
  if (!existsSync(file)) {
    if (r.timedOut || /timed out|timeout|Killed/i.test(r.out) || r.code === 137) throw new ConvertError(422, "CONVERT_TIMEOUT", "This file took too long to convert. Try a smaller file.");
    if (/password/i.test(r.out)) throw new ConvertError(422, "ENCRYPTED", "This file is password-protected. Remove the password in Office first.");
    throw new ConvertError(422, "CONVERT_FAILED", "This file could not be converted. It may be damaged or password-protected.");
  }
  const st = await fs.lstat(file);
  if (!st.isFile()) throw new ConvertError(422, "CONVERT_FAILED", "This file could not be converted.");
  if (st.size > cfg.maxOutputBytes) throw new ConvertError(413, "OUTPUT_TOO_LARGE", "The converted PDF is too large.");
  const fh = await fs.open(file, "r");
  try {
    const head = Buffer.alloc(5);
    await fh.read(head, 0, 5, 0);
    if (head.toString("latin1") !== "%PDF-") throw new ConvertError(422, "CONVERT_FAILED", "This file could not be converted.");
  } finally {
    await fh.close();
  }
  return { file, size: st.size };
}
