"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.qpdfForTest = exports.OFFICE_EXT = exports.pdfPasswordTooLong = exports.PDF_PASSWORD_MAX = exports.PDF_MAGIC = exports.pdfServerCfg = exports.PdfServerError = void 0;
exports.serverToolsReady = serverToolsReady;
exports.newJobDir = newJobDir;
exports.removeJobDir = removeJobDir;
exports.sweepJobDirs = sweepJobDirs;
exports.startJobSweeper = startJobSweeper;
exports.sniff = sniff;
exports.qpdfLimits = qpdfLimits;
exports.checkOutput = checkOutput;
exports.repairPdf = repairPdf;
exports.protectPdf = protectPdf;
exports.unlockPdf = unlockPdf;
exports.officeMagicOk = officeMagicOk;
exports.officeToPdf = officeToPdf;
exports.busyLanes = busyLanes;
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
const node_child_process_1 = require("node:child_process");
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
class PdfServerError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
exports.PdfServerError = PdfServerError;
exports.pdfServerCfg = {
    workDir: process.env.PDF_WORK_DIR || ((0, node_fs_1.existsSync)("/var/lib/rb-pdf") ? "/var/lib/rb-pdf" : node_path_1.default.join(node_os_1.default.tmpdir(), "rb-pdf")),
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
function serverToolsReady() {
    const wrapperOk = !exports.pdfServerCfg.officeWrapper || (0, node_fs_1.existsSync)(exports.pdfServerCfg.officeWrapper);
    return { qpdf: (0, node_fs_1.existsSync)(exports.pdfServerCfg.qpdf), office: (0, node_fs_1.existsSync)(exports.pdfServerCfg.soffice) && wrapperOk };
}
/**
 * Tiny FIFO semaphore (one per engine). BUG-1621: a job waits at most `maxWaitMs` for its turn, so
 * queue time + run time stays under the nginx timeout (180 s); otherwise 503 PDF_BUSY (not counted).
 */
function lane(concurrency, maxWaitMs) {
    let active = 0;
    const waiting = [];
    return {
        get size() {
            return active + waiting.length;
        },
        async run(job) {
            if (active + waiting.length >= concurrency + exports.pdfServerCfg.maxQueue) {
                throw new PdfServerError(503, "PDF_BUSY", "The converter is busy right now. Please try again in a minute.");
            }
            if (active >= concurrency) {
                let wake;
                const turn = new Promise((r) => (wake = r));
                waiting.push(wake);
                let timer;
                const late = new Promise((r) => (timer = setTimeout(() => r("late"), maxWaitMs)));
                const first = await Promise.race([turn.then(() => "turn"), late]);
                clearTimeout(timer);
                if (first === "late") {
                    const i = waiting.indexOf(wake);
                    if (i >= 0)
                        waiting.splice(i, 1);
                    else
                        waiting.shift()?.(); // woken at the same moment: pass the turn on
                    throw new PdfServerError(503, "PDF_BUSY", "The converter is busy right now. Please try again in a minute.");
                }
            }
            active++;
            try {
                return await job();
            }
            finally {
                active--;
                waiting.shift()?.();
            }
        },
    };
}
const officeLane = lane(1, Number(process.env.PDF_OFFICE_MAX_WAIT_MS) || 25_000);
const qpdfLane = lane(2, Number(process.env.PDF_QPDF_MAX_WAIT_MS) || 60_000);
async function newJobDir() {
    await promises_1.default.mkdir(exports.pdfServerCfg.workDir, { recursive: true, mode: 0o711 });
    const dir = node_path_1.default.join(exports.pdfServerCfg.workDir, `j${Date.now().toString(36)}-${(0, node_crypto_1.randomBytes)(6).toString("hex")}`);
    await promises_1.default.mkdir(dir, { mode: 0o700 });
    return dir;
}
const JOB_RE = /^j[a-z0-9]+-[a-f0-9]{12}$/;
let log = { warn: (o, msg) => console.warn(msg, o) };
/** Deletes a job folder. If it is still owned by the conversion user (EACCES), asks the root wrapper. */
async function removeJobDir(dir) {
    const root = exports.pdfServerCfg.workDir + node_path_1.default.sep;
    if (!dir.startsWith(root) || !JOB_RE.test(node_path_1.default.basename(dir)) || node_path_1.default.dirname(dir) !== exports.pdfServerCfg.workDir)
        return;
    try {
        await promises_1.default.rm(dir, { recursive: true, force: true });
    }
    catch (e) {
        const code = e.code;
        const w = exports.pdfServerCfg.officeWrapper;
        if ((code === "EACCES" || code === "EPERM") && w && (0, node_fs_1.existsSync)(w)) {
            const r = await run("/usr/bin/sudo", ["-n", w, "--remove", dir], 30_000).catch((err) => ({ code: -1, out: String(err) }));
            if (r.code === 0 && !(0, node_fs_1.existsSync)(dir))
                return;
            log.warn({ dir: node_path_1.default.basename(dir), code, wrapper: r.code }, "pdf job folder could not be removed");
            return;
        }
        log.warn({ dir: node_path_1.default.basename(dir), code }, "pdf job folder could not be removed");
    }
}
/** Removes job folders older than `sweepAgeMs` (left by a crash, restart or timeout). Returns how many. */
async function sweepJobDirs(now = Date.now()) {
    let names;
    try {
        names = await promises_1.default.readdir(exports.pdfServerCfg.workDir);
    }
    catch {
        return 0;
    }
    let n = 0;
    for (const name of names) {
        if (!JOB_RE.test(name))
            continue;
        const dir = node_path_1.default.join(exports.pdfServerCfg.workDir, name);
        const st = await promises_1.default.lstat(dir).catch(() => null);
        if (!st || !st.isDirectory() || now - st.mtimeMs < exports.pdfServerCfg.sweepAgeMs)
            continue;
        await removeJobDir(dir);
        if (!(0, node_fs_1.existsSync)(dir))
            n++;
    }
    return n;
}
let sweeper = null;
/** Startup sweep plus one every 5 minutes. */
function startJobSweeper(logger, everyMs = 5 * 60_000) {
    if (logger)
        log = logger;
    const tick = () => sweepJobDirs()
        .then((n) => {
        if (n)
            log.info?.({ removed: n }, "pdf job folders swept");
    })
        .catch((e) => log.warn({ err: String(e) }, "pdf job sweep failed"));
    void tick();
    if (sweeper)
        clearInterval(sweeper);
    sweeper = setInterval(tick, everyMs);
    sweeper.unref();
    return () => {
        if (sweeper)
            clearInterval(sweeper);
        sweeper = null;
    };
}
function run(cmd, args, timeoutMs, cwd) {
    return new Promise((resolve, reject) => {
        const child = (0, node_child_process_1.spawn)(cmd, args, { cwd, stdio: ["ignore", "pipe", "pipe"], env: { PATH: "/usr/bin:/bin", LANG: "C.UTF-8", HOME: cwd || node_os_1.default.tmpdir() } });
        let out = "";
        const add = (b) => {
            if (out.length < 8000)
                out += b.toString("utf8");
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
async function writePrivate(file, text) {
    await promises_1.default.writeFile(file, text, { mode: 0o600 });
}
/** BUG-1628: "%PDF-" at the start (a UTF-8 BOM or whitespace before it is fine). */
const PDF_MAGIC = (b) => /^(?:\xef\xbb\xbf)?[\s\0]{0,64}%PDF-/.test(b.subarray(0, 80).toString("latin1"));
exports.PDF_MAGIC = PDF_MAGIC;
/** Repair also accepts a header further in (junk before it is one of the things it fixes). */
const PDF_MAGIC_REPAIR = (b) => b.subarray(0, 1024).includes(Buffer.from("%PDF-"));
async function sniff(file) {
    const fh = await promises_1.default.open(file, "r");
    try {
        const buf = Buffer.alloc(2048);
        const { bytesRead } = await fh.read(buf, 0, 2048, 0);
        return buf.subarray(0, bytesRead);
    }
    finally {
        await fh.close();
    }
}
// ---------------------------------------------------------------- qpdf
/** BUG-1624: prlimit arguments for one qpdf run (exported for tests). */
function qpdfLimits() {
    const c = exports.pdfServerCfg;
    return [
        `--as=${c.qpdfMemMb * 1024 * 1024}`,
        `--fsize=${c.outMaxMb * 1024 * 1024}`,
        `--cpu=${Math.ceil(c.qpdfTimeoutMs / 1000)}`,
        "--nofile=64",
        "--core=0",
    ];
}
const TOO_BIG = () => new PdfServerError(422, "PDF_TOO_COMPLEX", "This PDF grows too large when it is processed, so the server stopped. Try a smaller or simpler file.");
async function qpdf(dir, args) {
    const c = exports.pdfServerCfg;
    const limited = !!c.prlimit && (0, node_fs_1.existsSync)(c.prlimit);
    const r = await qpdfLane.run(() => (limited ? run(c.prlimit, [...qpdfLimits(), "--", c.qpdf, ...args], c.qpdfTimeoutMs, dir) : run(c.qpdf, args, c.qpdfTimeoutMs, dir)));
    // SIGXFSZ: output over the size cap; SIGXCPU / SIGKILL: CPU cap or timeout; bad_alloc: memory cap
    if (r.signal === "SIGXFSZ" || r.signal === "SIGXCPU" || r.signal === "SIGKILL" || /bad_alloc|out of memory|File too large/i.test(r.out)) {
        await promises_1.default.rm(node_path_1.default.join(dir, "out.pdf"), { force: true });
        throw TOO_BIG();
    }
    return r;
}
/** BUG-1624: refuse a result over the output cap (checked before anything reads it). */
async function checkOutput(file) {
    const { size } = await promises_1.default.stat(file);
    if (size > exports.pdfServerCfg.outMaxMb * 1024 * 1024)
        throw TOO_BIG();
    return size;
}
const okQpdf = (code) => code === 0 || code === 3; // 3 = success with warnings
async function repairPdf(dir, input) {
    const head = await sniff(input);
    if (!PDF_MAGIC_REPAIR(head))
        throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF, so it cannot be repaired.");
    const out = node_path_1.default.join(dir, "out.pdf");
    let r = await qpdf(dir, ["--warning-exit-0", "--object-streams=generate", "--", input, out]);
    if (!okQpdf(r.code) && /password|encrypt/i.test(r.out))
        throw new PdfServerError(422, "ENCRYPTED", "This PDF is password-protected. Unlock it first, then repair it.");
    if (!okQpdf(r.code)) {
        // Second try: rebuild without object streams (helps with broken streams).
        r = await qpdf(dir, ["--warning-exit-0", "--decode-level=generalized", "--object-streams=disable", "--", input, out]);
    }
    if (!okQpdf(r.code) || !(0, node_fs_1.existsSync)(out))
        throw new PdfServerError(422, "REPAIR_FAILED", "This PDF is damaged beyond repair.");
    return out;
}
/** BUG-1733: AES-256 (R6) uses at most 127 UTF-8 bytes of a password; a longer one makes a file nobody can open. */
exports.PDF_PASSWORD_MAX = 127;
const pdfPasswordTooLong = (pw) => Buffer.byteLength(pw, "utf8") > exports.PDF_PASSWORD_MAX;
exports.pdfPasswordTooLong = pdfPasswordTooLong;
async function protectPdf(dir, input, o) {
    if (!(0, exports.PDF_MAGIC)(await sniff(input)))
        throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF.");
    const out = node_path_1.default.join(dir, "out.pdf");
    const owner = o.ownerPassword || (0, node_crypto_1.randomBytes)(18).toString("base64url");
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
    const argFile = node_path_1.default.join(dir, "args.txt");
    if (args.some((a) => /[\r\n]/.test(a)))
        throw new PdfServerError(400, "BAD_PASSWORD", "Passwords cannot contain line breaks.");
    await writePrivate(argFile, args.join("\n"));
    const r = await qpdf(dir, [`@${argFile}`]);
    await promises_1.default.rm(argFile, { force: true });
    if (!okQpdf(r.code) && /password|encrypt/i.test(r.out))
        throw new PdfServerError(422, "ENCRYPTED", "This PDF already has a password. Unlock it first.");
    if (!okQpdf(r.code) || !(0, node_fs_1.existsSync)(out))
        throw new PdfServerError(422, "PROTECT_FAILED", "This PDF could not be protected. It may be damaged; try Repair PDF first.");
    return out;
}
async function unlockPdf(dir, input, password) {
    if (!(0, exports.PDF_MAGIC)(await sniff(input)))
        throw new PdfServerError(422, "NOT_PDF", "This file is not a PDF.");
    const check = await qpdf(dir, ["--is-encrypted", input]);
    const wasLocked = check.code === 0;
    const out = node_path_1.default.join(dir, "out.pdf");
    const pwFile = node_path_1.default.join(dir, "pw.txt");
    await writePrivate(pwFile, password);
    const r = await qpdf(dir, [`--password-file=${pwFile}`, "--decrypt", "--warning-exit-0", "--", input, out]);
    await promises_1.default.rm(pwFile, { force: true });
    if (!okQpdf(r.code)) {
        if (/invalid password/i.test(r.out))
            throw new PdfServerError(400, "WRONG_PASSWORD", password ? "That password is not correct." : "This PDF needs its password to open. Type it and try again.");
        throw new PdfServerError(422, "UNLOCK_FAILED", "This PDF could not be unlocked.");
    }
    return { file: out, wasLocked };
}
// ---------------------------------------------------------------- LibreOffice
exports.OFFICE_EXT = {
    "word-to-pdf": ["doc", "docx", "odt", "rtf", "txt"],
    "excel-to-pdf": ["xls", "xlsx", "ods", "csv"],
};
/** Checks the file really is what its extension says (ZIP / OLE / RTF / text). */
function officeMagicOk(ext, head) {
    const zip = head[0] === 0x50 && head[1] === 0x4b;
    const ole = head.subarray(0, 4).equals(Buffer.from([0xd0, 0xcf, 0x11, 0xe0]));
    if (["docx", "xlsx", "odt", "ods"].includes(ext))
        return zip;
    if (["doc", "xls"].includes(ext))
        return ole;
    if (ext === "rtf")
        return head.subarray(0, 5).toString("latin1") === "{\\rtf";
    if (ext === "txt" || ext === "csv")
        return !head.includes(0);
    return false;
}
async function officeToPdf(dir, input) {
    const outDir = node_path_1.default.join(dir, "out");
    await promises_1.default.mkdir(outDir, { mode: 0o700 });
    const w = exports.pdfServerCfg.officeWrapper;
    const r = await officeLane.run(() => w
        ? run("/usr/bin/sudo", ["-n", w, dir, node_path_1.default.basename(input)], exports.pdfServerCfg.officeWrapperTimeoutMs)
        : run(exports.pdfServerCfg.soffice, ["--headless", "--norestore", "--nolockcheck", "--nodefault", `-env:UserInstallation=file://${node_path_1.default.join(dir, "profile")}`, "--convert-to", "pdf", "--outdir", outDir, input], exports.pdfServerCfg.officeTimeoutMs, dir));
    const out = node_path_1.default.join(outDir, `${node_path_1.default.parse(input).name}.pdf`);
    if (!(0, node_fs_1.existsSync)(out)) {
        if (/timed out|timeout|RuntimeMaxSec|Killed/i.test(r.out) || r.code === 137)
            throw new PdfServerError(422, "CONVERT_TIMEOUT", "This file took too long to convert. Try a smaller file.");
        if (/password/i.test(r.out))
            throw new PdfServerError(422, "ENCRYPTED", "This file is password-protected. Remove the password in Office first.");
        throw new PdfServerError(422, "CONVERT_FAILED", "This file could not be converted. It may be damaged or password-protected.");
    }
    return out;
}
function busyLanes() {
    return { office: officeLane.size, qpdf: qpdfLane.size };
}
exports.qpdfForTest = qpdf;
