"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_child_process_1 = require("node:child_process");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const node_test_1 = require("node:test");
const pdf_lib_1 = require("pdf-lib");
const pdfSign_1 = require("./pdfSign");
const tmp = node_path_1.default.join(node_os_1.default.tmpdir(), `rb-sign-test-${process.pid}`);
pdfSign_1.signCfg.dir = node_path_1.default.join(tmp, "keys");
(0, node_test_1.after)(() => promises_1.default.rm(tmp, { recursive: true, force: true }));
const hasPdfsig = (0, node_child_process_1.spawnSync)("pdfsig", ["-v"]).status !== null;
async function samplePdf() {
    const d = await pdf_lib_1.PDFDocument.create();
    const p = d.addPage([300, 200]);
    p.drawText("Contract", { x: 30, y: 150, size: 18, font: await d.embedFont(pdf_lib_1.StandardFonts.Helvetica) });
    return Buffer.from(await d.save());
}
(0, node_test_1.test)("BUG-1665: self-signed PAdES signature, keys 0600 outside the repo, owner-scoped", async () => {
    const who = { name: "Test User", email: "test@example.com" };
    const signed = await (0, pdfSign_1.signPdfDigital)("user_abc123", who, await samplePdf(), { reason: "Approved" });
    strict_1.default.ok(signed.includes(Buffer.from("/ETSI.CAdES.detached")));
    strict_1.default.ok(signed.includes(Buffer.from("/ByteRange")));
    const st = await promises_1.default.stat(node_path_1.default.join(pdfSign_1.signCfg.dir, "user_abc123.key.pem"));
    strict_1.default.equal(st.mode & 0o777, 0o600);
    strict_1.default.equal((await promises_1.default.stat(pdfSign_1.signCfg.dir)).mode & 0o777, 0o700);
    // the same account reuses its certificate; another account gets its own
    const a = await (0, pdfSign_1.userCertificate)("user_abc123", who);
    const b = await (0, pdfSign_1.userCertificate)("user_other99", { name: "Other", email: "o@example.com" });
    strict_1.default.notEqual(a.fingerprint, b.fingerprint);
    strict_1.default.equal(a.subject, "Test User");
    strict_1.default.ok(!a.certPem.includes("PRIVATE KEY"));
    if (hasPdfsig) {
        const f = node_path_1.default.join(tmp, "signed.pdf");
        await promises_1.default.writeFile(f, signed);
        const out = (0, node_child_process_1.spawnSync)("pdfsig", [f]).stdout.toString();
        strict_1.default.match(out, /Signature is Valid/);
        strict_1.default.match(out, /Signer Certificate Common Name: Test User/);
        strict_1.default.match(out, /ETSI\.CAdES\.detached|PAdES/);
        // a changed byte after signing breaks the signature
        const bad = Buffer.from(signed);
        const i = bad.indexOf(Buffer.from("Contract"));
        if (i > 0) {
            bad[i] = 0x63;
            await promises_1.default.writeFile(f, bad);
            strict_1.default.doesNotMatch((0, node_child_process_1.spawnSync)("pdfsig", [f]).stdout.toString(), /Signature is Valid/);
        }
    }
    void node_child_process_1.execFileSync;
});
(0, node_test_1.test)("BUG-1665: bad input and bad ids are refused", async () => {
    await strict_1.default.rejects((0, pdfSign_1.signPdfDigital)("user_abc123", { name: "x", email: "x@y.z" }, Buffer.from("hello"), {}), (e) => e instanceof pdfSign_1.PdfSignError && e.code === "NOT_PDF");
    await strict_1.default.rejects((0, pdfSign_1.signPdfDigital)("../../etc/passwd", { name: "x", email: "x@y.z" }, await samplePdf(), {}), (e) => e instanceof pdfSign_1.PdfSignError && e.code === "BAD_USER");
});
(0, node_test_1.test)("BUG-1734: an already-signed PDF is refused (signing again would break the first signature)", async () => {
    const who = { name: "Test User", email: "test@example.com" };
    const plain = await samplePdf();
    strict_1.default.equal((0, pdfSign_1.hasDigitalSignature)(plain), false);
    const once = await (0, pdfSign_1.signPdfDigital)("user_abc123", who, plain, {});
    strict_1.default.equal((0, pdfSign_1.hasDigitalSignature)(once), true);
    await strict_1.default.rejects((0, pdfSign_1.signPdfDigital)("user_abc123", who, once, {}), (e) => e instanceof pdfSign_1.PdfSignError && e.code === "ALREADY_SIGNED" && e.status === 409);
});
(0, node_test_1.test)("BUG-1736: signing keys are deleted with the account, and swept for deleted accounts", async () => {
    const who = { name: "Gone User", email: "gone@example.com" };
    await (0, pdfSign_1.userCertificate)("user_gone01", who);
    await (0, pdfSign_1.userCertificate)("user_keep01", who);
    const has = async (id) => (await promises_1.default.readdir(pdfSign_1.signCfg.dir)).filter((f) => f.startsWith(id + ".")).length;
    strict_1.default.equal(await has("user_gone01"), 2);
    await (0, pdfSign_1.deleteSigningKeys)("user_gone01");
    strict_1.default.equal(await has("user_gone01"), 0);
    await (0, pdfSign_1.deleteSigningKeys)("user_gone01"); // missing files are fine
    await (0, pdfSign_1.deleteSigningKeys)("../../etc/passwd"); // bad ids are ignored
    await (0, pdfSign_1.userCertificate)("user_gone02", who);
    const n = await (0, pdfSign_1.sweepSigningKeys)(async (ids) => new Set(ids.filter((i) => i !== "user_gone02")));
    strict_1.default.equal(n, 1);
    strict_1.default.equal(await has("user_gone02"), 0);
    strict_1.default.equal(await has("user_keep01"), 2);
});
