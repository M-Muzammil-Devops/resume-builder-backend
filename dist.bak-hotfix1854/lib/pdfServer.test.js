"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_child_process_1 = require("node:child_process");
const node_fs_1 = require("node:fs");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const node_test_1 = require("node:test");
const pdfServer_1 = require("./pdfServer");
const node_zlib_1 = __importDefault(require("node:zlib"));
const pdf_lib_1 = require("pdf-lib");
pdfServer_1.pdfServerCfg.workDir = node_path_1.default.join(node_os_1.default.tmpdir(), `rb-pdf-test-${process.pid}`);
(0, node_test_1.after)(() => promises_1.default.rm(pdfServer_1.pdfServerCfg.workDir, { recursive: true, force: true }));
/** A one-page PDF whose xref offsets are all wrong (qpdf has to rebuild it). */
const BROKEN = `%PDF-1.4
1 0 obj << /Type /Catalog /Pages 2 0 R >> endobj
2 0 obj << /Type /Pages /Kids [3 0 R] /Count 1 >> endobj
3 0 obj << /Type /Page /Parent 2 0 R /MediaBox [0 0 200 200] >> endobj
xref
0 4
0000000000 65535 f 
0000000999 00000 n 
0000000999 00000 n 
0000000999 00000 n 
trailer << /Size 4 /Root 1 0 R >>
startxref
9999
%%EOF
`;
const hasQpdf = (0, node_fs_1.existsSync)("/usr/bin/qpdf");
(0, node_test_1.test)("pdf server: office magic bytes match the extension", () => {
    const zip = Buffer.from([0x50, 0x4b, 3, 4, 0]);
    const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]);
    strict_1.default.ok((0, pdfServer_1.officeMagicOk)("docx", zip));
    strict_1.default.ok(!(0, pdfServer_1.officeMagicOk)("docx", ole));
    strict_1.default.ok((0, pdfServer_1.officeMagicOk)("xls", ole));
    strict_1.default.ok(!(0, pdfServer_1.officeMagicOk)("xlsx", Buffer.from("%PDF-1.7")));
    strict_1.default.ok((0, pdfServer_1.officeMagicOk)("rtf", Buffer.from("{\\rtf1 hi}")));
    strict_1.default.ok((0, pdfServer_1.officeMagicOk)("csv", Buffer.from("a,b\n1,2")));
    strict_1.default.ok(!(0, pdfServer_1.officeMagicOk)("csv", Buffer.from([0x61, 0, 0x62])));
    strict_1.default.ok(!(0, pdfServer_1.officeMagicOk)("exe", zip));
});
(0, node_test_1.test)("pdf server: job folders are private and removed", async () => {
    const dir = await (0, pdfServer_1.newJobDir)();
    strict_1.default.match(node_path_1.default.basename(dir), /^j[a-z0-9]+-[a-f0-9]{12}$/);
    // POSIX permissions only (Windows reports 0o666 / 0o777 for every folder)
    if (process.platform !== "win32")
        strict_1.default.equal((await promises_1.default.stat(dir)).mode & 0o777, 0o700);
    await (0, pdfServer_1.removeJobDir)(dir);
    strict_1.default.ok(!(0, node_fs_1.existsSync)(dir));
    await (0, pdfServer_1.removeJobDir)("/etc"); // outside the work dir: ignored
    strict_1.default.ok((0, node_fs_1.existsSync)("/etc"));
});
(0, node_test_1.test)("pdf server: repair, protect, unlock with qpdf", { skip: !hasQpdf && "qpdf not installed" }, async () => {
    const dir = await (0, pdfServer_1.newJobDir)();
    try {
        const input = node_path_1.default.join(dir, "input.pdf");
        await promises_1.default.writeFile(input, BROKEN);
        const fixed = await (0, pdfServer_1.repairPdf)(dir, input);
        const fixedBytes = await promises_1.default.readFile(fixed);
        strict_1.default.ok(fixedBytes.subarray(0, 5).toString() === "%PDF-");
        await promises_1.default.writeFile(input, fixedBytes);
        const locked = await (0, pdfServer_1.protectPdf)(dir, input, { password: "s3cret pass", allowPrint: true, allowCopy: false, allowEdit: false });
        const lockedBytes = await promises_1.default.readFile(locked);
        strict_1.default.ok(lockedBytes.includes(Buffer.from("/Encrypt")));
        await promises_1.default.writeFile(input, lockedBytes);
        await strict_1.default.rejects((0, pdfServer_1.unlockPdf)(dir, input, "wrong"), (e) => e instanceof pdfServer_1.PdfServerError && e.code === "WRONG_PASSWORD");
        const open = await (0, pdfServer_1.unlockPdf)(dir, input, "s3cret pass");
        strict_1.default.equal(open.wasLocked, true);
        strict_1.default.ok(!(await promises_1.default.readFile(open.file)).includes(Buffer.from("/Encrypt")));
        // Password files never stay on disk.
        strict_1.default.ok(!(0, node_fs_1.existsSync)(node_path_1.default.join(dir, "pw.txt")) && !(0, node_fs_1.existsSync)(node_path_1.default.join(dir, "args.txt")));
        await promises_1.default.writeFile(input, "not a pdf at all");
        await strict_1.default.rejects((0, pdfServer_1.repairPdf)(dir, input), (e) => e instanceof pdfServer_1.PdfServerError && e.code === "NOT_PDF");
    }
    finally {
        await (0, pdfServer_1.removeJobDir)(dir);
    }
});
(0, node_test_1.test)("pdf server: sweeper removes old job folders only (BUG-1625)", async () => {
    const oldDir = await (0, pdfServer_1.newJobDir)();
    const freshDir = await (0, pdfServer_1.newJobDir)();
    await promises_1.default.writeFile(node_path_1.default.join(oldDir, "input.pdf"), "x");
    const other = node_path_1.default.join(pdfServer_1.pdfServerCfg.workDir, "keep-me");
    await promises_1.default.mkdir(other, { recursive: true });
    const old = new Date(Date.now() - 60 * 60_000);
    await promises_1.default.utimes(oldDir, old, old);
    await promises_1.default.utimes(other, old, old);
    const n = await (0, pdfServer_1.sweepJobDirs)();
    strict_1.default.ok(n >= 1);
    strict_1.default.ok(!(0, node_fs_1.existsSync)(oldDir), "old job folder removed");
    strict_1.default.ok((0, node_fs_1.existsSync)(freshDir), "fresh job folder kept");
    strict_1.default.ok((0, node_fs_1.existsSync)(other), "non-job folder ignored");
    await (0, pdfServer_1.removeJobDir)(freshDir);
    await promises_1.default.rm(other, { recursive: true, force: true });
    // a path that only looks like a job folder outside the work dir is ignored
    await (0, pdfServer_1.removeJobDir)(node_path_1.default.join(node_os_1.default.tmpdir(), "jabc-0123456789ab"));
});
(0, node_test_1.test)("BUG-1628: %PDF- must be at the start (BOM / whitespace allowed)", async () => {
    const { PDF_MAGIC } = await Promise.resolve().then(() => __importStar(require("./pdfServer")));
    strict_1.default.equal(PDF_MAGIC(Buffer.from("%PDF-1.7\n")), true);
    strict_1.default.equal(PDF_MAGIC(Buffer.from("\ufeff%PDF-1.4", "utf8")), true);
    strict_1.default.equal(PDF_MAGIC(Buffer.from("\r\n  %PDF-1.4")), true);
    strict_1.default.equal(PDF_MAGIC(Buffer.from("<html>junk %PDF-1.4")), false);
    strict_1.default.equal(PDF_MAGIC(Buffer.from("x".repeat(500) + "%PDF-1.4")), false);
});
(0, node_test_1.test)("BUG-1681: protect with a permissions password and separate comment / form / assembly rights", { skip: !hasQpdf && "qpdf not installed" }, async () => {
    const { execFileSync } = await Promise.resolve().then(() => __importStar(require("node:child_process")));
    const dir = await (0, pdfServer_1.newJobDir)();
    try {
        const input = node_path_1.default.join(dir, "input.pdf");
        await promises_1.default.writeFile(input, BROKEN);
        await promises_1.default.writeFile(input, await promises_1.default.readFile(await (0, pdfServer_1.repairPdf)(dir, input)));
        const out = await (0, pdfServer_1.protectPdf)(dir, input, { password: "open pass", ownerPassword: "owner pass", allowPrint: false, allowCopy: false, allowEdit: false, allowComments: true, allowForms: true, allowAssemble: false });
        const info = execFileSync("qpdf", ["--show-encryption", "--password=owner pass", out]).toString();
        strict_1.default.match(info, /Supplied password is owner password/);
        strict_1.default.match(info, /modify annotations: allowed/);
        strict_1.default.match(info, /modify forms: allowed/);
        strict_1.default.match(info, /modify document assembly: not allowed/);
        strict_1.default.match(info, /modify other: not allowed/);
        strict_1.default.match(info, /print high resolution: not allowed/);
    }
    finally {
        await (0, pdfServer_1.removeJobDir)(dir);
    }
});
// BUG-1624: qpdf runs under prlimit; a decompression bomb hits the file-size cap instead of the disk.
(0, node_test_1.test)("BUG-1624 qpdf is capped (memory, output size, CPU)", { skip: !(0, node_fs_1.existsSync)("/usr/bin/prlimit") || !(0, node_fs_1.existsSync)(pdfServer_1.pdfServerCfg.qpdf) }, async () => {
    const lim = (0, pdfServer_1.qpdfLimits)();
    strict_1.default.ok(lim.some((a) => a.startsWith("--as=")) && lim.some((a) => a.startsWith("--fsize=")) && lim.some((a) => a.startsWith("--cpu=")));
    const doc = await pdf_lib_1.PDFDocument.create();
    const pg = doc.addPage([200, 200]);
    const bomb = doc.context.register(doc.context.stream(node_zlib_1.default.deflateSync(Buffer.alloc(40 * 1024 * 1024)), { Filter: "FlateDecode" }));
    pg.node.set(pdf_lib_1.PDFName.of("Contents"), bomb);
    const bytes = await doc.save({ useObjectStreams: false });
    strict_1.default.ok(bytes.length < 200 * 1024, `bomb is small: ${bytes.length}`);
    const dir = await (0, pdfServer_1.newJobDir)();
    const saved = pdfServer_1.pdfServerCfg.outMaxMb;
    try {
        const input = node_path_1.default.join(dir, "in.pdf");
        await promises_1.default.writeFile(input, bytes);
        pdfServer_1.pdfServerCfg.outMaxMb = 8;
        await strict_1.default.rejects((0, pdfServer_1.qpdfForTest)(dir, ["--stream-data=uncompress", "--", input, node_path_1.default.join(dir, "out.pdf")]), (e) => e instanceof pdfServer_1.PdfServerError && e.code === "PDF_TOO_COMPLEX");
        strict_1.default.equal((0, node_fs_1.existsSync)(node_path_1.default.join(dir, "out.pdf")), false, "partial output removed");
        pdfServer_1.pdfServerCfg.outMaxMb = 64;
        const ok = await (0, pdfServer_1.qpdfForTest)(dir, ["--stream-data=uncompress", "--", input, node_path_1.default.join(dir, "out.pdf")]);
        strict_1.default.ok(ok.code === 0 || ok.code === 3);
        pdfServer_1.pdfServerCfg.outMaxMb = 8;
        await strict_1.default.rejects((0, pdfServer_1.checkOutput)(node_path_1.default.join(dir, "out.pdf")), (e) => e instanceof pdfServer_1.PdfServerError && e.code === "PDF_TOO_COMPLEX");
    }
    finally {
        pdfServer_1.pdfServerCfg.outMaxMb = saved;
        await (0, pdfServer_1.removeJobDir)(dir);
    }
});
(0, node_test_1.test)("BUG-1733: passwords are limited to 127 UTF-8 bytes (AES-256 R6), and a 127-byte password opens", { skip: !hasQpdf && "qpdf not installed" }, async () => {
    strict_1.default.equal(pdfServer_1.PDF_PASSWORD_MAX, 127);
    strict_1.default.equal((0, pdfServer_1.pdfPasswordTooLong)("Q".repeat(127)), false);
    strict_1.default.equal((0, pdfServer_1.pdfPasswordTooLong)("Q".repeat(127) + "!"), true);
    strict_1.default.equal((0, pdfServer_1.pdfPasswordTooLong)("پ".repeat(63)), false); // 126 bytes
    strict_1.default.equal((0, pdfServer_1.pdfPasswordTooLong)("پ".repeat(64)), true); // 128 bytes
    const dir = await (0, pdfServer_1.newJobDir)();
    try {
        const d = await pdf_lib_1.PDFDocument.create();
        d.addPage([200, 200]);
        const input = node_path_1.default.join(dir, "in.pdf");
        await promises_1.default.writeFile(input, await d.save());
        const pw = "Q".repeat(126) + "!";
        const out = await (0, pdfServer_1.protectPdf)(dir, input, { password: pw, allowPrint: true, allowCopy: true, allowEdit: true });
        const r = (0, node_child_process_1.spawnSync)("qpdf", ["--password=" + pw, "--check", out]);
        strict_1.default.equal(r.status, 0, r.stdout.toString() + r.stderr.toString());
    }
    finally {
        await (0, pdfServer_1.removeJobDir)(dir);
    }
});
