"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PdfSignError = exports.signCfg = void 0;
exports.userCertificate = userCertificate;
exports.hasDigitalSignature = hasDigitalSignature;
exports.deleteSigningKeys = deleteSigningKeys;
exports.sweepSigningKeys = sweepSigningKeys;
exports.signPdfDigital = signPdfDigital;
/**
 * BUG-1665: certificate-based (PAdES, ETSI.CAdES.detached) signatures with a SELF-SIGNED certificate.
 *
 * - One certificate per account, made on first use: RSA-2048 key + X.509 (CN = the user's name,
 *   O = "CVotter self-signed", 3 years). PDF readers show the signer as "not trusted /
 *   unknown issuer" unless the user trusts the certificate; the signature still proves the file
 *   was not changed after signing.
 * - Keys live OUTSIDE the repository in PDF_SIGN_DIR (default /var/lib/rb-sign): folder 0700, one
 *   file per user `<id>.key.pem` / `<id>.cert.pem`, mode 0600. They are never logged, printed,
 *   returned by the API or committed (the folder is also git-ignored if pointed inside the repo).
 * - Signing runs on the server and only ever with the caller's own key (owner-scoped).
 */
const node_crypto_1 = require("node:crypto");
const node_fs_1 = require("node:fs");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const node_forge_1 = __importDefault(require("node-forge"));
const pdf_lib_1 = require("pdf-lib");
const signpdf_1 = require("@signpdf/signpdf");
const signer_p12_1 = require("@signpdf/signer-p12");
const placeholder_pdf_lib_1 = require("@signpdf/placeholder-pdf-lib");
const utils_1 = require("@signpdf/utils");
exports.signCfg = {
    dir: process.env.PDF_SIGN_DIR || "/var/lib/rb-sign",
};
class PdfSignError extends Error {
    status;
    code;
    constructor(status, code, message) {
        super(message);
        this.status = status;
        this.code = code;
    }
}
exports.PdfSignError = PdfSignError;
const safeId = (id) => {
    if (!/^[A-Za-z0-9_-]{6,64}$/.test(id))
        throw new PdfSignError(400, "BAD_USER", "Unknown account.");
    return id;
};
async function ensureDir() {
    await promises_1.default.mkdir(exports.signCfg.dir, { recursive: true, mode: 0o700 });
    await promises_1.default.chmod(exports.signCfg.dir, 0o700);
}
async function writeSecret(file, data) {
    const tmp = `${file}.${(0, node_crypto_1.randomBytes)(6).toString("hex")}.tmp`;
    await promises_1.default.writeFile(tmp, data, { mode: 0o600, flag: "wx" });
    await promises_1.default.rename(tmp, file);
}
/** The user's key + self-signed certificate (made once). Returns PEMs (kept in memory only). */
async function userCert(userId, who) {
    const id = safeId(userId);
    await ensureDir();
    const keyFile = node_path_1.default.join(exports.signCfg.dir, `${id}.key.pem`);
    const certFile = node_path_1.default.join(exports.signCfg.dir, `${id}.cert.pem`);
    if (!(0, node_fs_1.existsSync)(keyFile) || !(0, node_fs_1.existsSync)(certFile)) {
        const { privateKey, publicKey } = (0, node_crypto_1.generateKeyPairSync)("rsa", { modulusLength: 2048 });
        const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
        const cert = node_forge_1.default.pki.createCertificate();
        cert.publicKey = node_forge_1.default.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
        cert.serialNumber = "01" + (0, node_crypto_1.randomBytes)(15).toString("hex");
        const now = new Date();
        cert.validity.notBefore = new Date(now.getTime() - 5 * 60_000);
        cert.validity.notAfter = new Date(now.getTime() + 3 * 365 * 24 * 3600_000);
        const attrs = [
            { name: "commonName", value: (who.name || who.email).slice(0, 64) },
            { name: "organizationName", value: "CVotter self-signed" },
            { shortName: "OU", value: "Not issued by a certificate authority" },
        ];
        cert.setSubject(attrs);
        cert.setIssuer(attrs);
        cert.setExtensions([
            { name: "basicConstraints", cA: false },
            { name: "keyUsage", digitalSignature: true, nonRepudiation: true },
            { name: "extKeyUsage", emailProtection: true },
            { name: "subjectAltName", altNames: [{ type: 1, value: who.email.slice(0, 120) }] },
        ]);
        cert.sign(node_forge_1.default.pki.privateKeyFromPem(keyPem), node_forge_1.default.md.sha256.create());
        await writeSecret(keyFile, keyPem);
        await writeSecret(certFile, node_forge_1.default.pki.certificateToPem(cert));
    }
    const keyPem = await promises_1.default.readFile(keyFile, "utf8");
    const certPem = await promises_1.default.readFile(certFile, "utf8");
    const der = node_forge_1.default.asn1.toDer(node_forge_1.default.pki.certificateToAsn1(node_forge_1.default.pki.certificateFromPem(certPem))).getBytes();
    const fingerprint = (0, node_crypto_1.createHash)("sha256").update(Buffer.from(der, "binary")).digest("hex").toUpperCase().match(/.{2}/g).join(":");
    return { keyPem, certPem, fingerprint };
}
/** Public part only (shown in the UI so a user can check / trust it). */
async function userCertificate(userId, who) {
    const c = await userCert(userId, who);
    const cert = node_forge_1.default.pki.certificateFromPem(c.certPem);
    return { certPem: c.certPem, fingerprint: c.fingerprint, subject: String(cert.subject.getField("CN")?.value ?? ""), notAfter: cert.validity.notAfter.toISOString() };
}
/** Sign a PDF (bytes) with the user's own self-signed certificate. */
/** BUG-1734: a signed PDF has a signature dictionary with a /ByteRange (any signer, any tool). */
function hasDigitalSignature(pdf) {
    return /\/ByteRange\s*\[/.test(pdf.toString("latin1"));
}
/** BUG-1736: removes the account's signing key and certificate (account deleted). Missing files are fine. */
async function deleteSigningKeys(userId) {
    let id;
    try {
        id = safeId(userId);
    }
    catch {
        return;
    }
    await Promise.all([`${id}.key.pem`, `${id}.cert.pem`].map((f) => promises_1.default.rm(node_path_1.default.join(exports.signCfg.dir, f), { force: true })));
}
/** BUG-1736: removes keys of accounts that no longer exist or were deleted (startup + daily). Returns how many accounts. */
async function sweepSigningKeys(isLive) {
    let names;
    try {
        names = await promises_1.default.readdir(exports.signCfg.dir);
    }
    catch {
        return 0;
    }
    const ids = [...new Set(names.map((n) => /^([A-Za-z0-9_-]{6,64})\.(?:key|cert)\.pem$/.exec(n)?.[1]).filter((x) => Boolean(x)))];
    if (!ids.length)
        return 0;
    const live = await isLive(ids);
    const gone = ids.filter((id) => !live.has(id));
    for (const id of gone)
        await deleteSigningKeys(id);
    return gone.length;
}
async function signPdfDigital(userId, who, pdf, o) {
    if (!/^(?:\xef\xbb\xbf)?[\s\0]{0,64}%PDF-/.test(pdf.subarray(0, 80).toString("latin1")))
        throw new PdfSignError(422, "NOT_PDF", "This file is not a PDF.");
    let doc;
    try {
        doc = await pdf_lib_1.PDFDocument.load(pdf, { updateMetadata: false });
    }
    catch (err) {
        if (/encrypt/i.test(String(err)))
            throw new PdfSignError(422, "ENCRYPTED", "This PDF has a password. Unlock it first.");
        throw new PdfSignError(422, "BAD_PDF", "This PDF could not be read. It may be damaged; try Repair PDF first.");
    }
    if (doc.isEncrypted)
        throw new PdfSignError(422, "ENCRYPTED", "This PDF has a password. Unlock it first.");
    // BUG-1734: saving the file again breaks a signature that is already in it (no incremental update yet).
    if (hasDigitalSignature(pdf))
        throw new PdfSignError(409, "ALREADY_SIGNED", "This PDF already has a digital signature. Signing it again would make that signature invalid, so it was not signed.");
    const { keyPem, certPem } = await userCert(userId, who);
    // in-memory PKCS#12 with a one-time passphrase (never stored)
    const pass = (0, node_crypto_1.randomBytes)(24).toString("base64url");
    const p12 = node_forge_1.default.pkcs12.toPkcs12Asn1(node_forge_1.default.pki.privateKeyFromPem(keyPem), [node_forge_1.default.pki.certificateFromPem(certPem)], pass, { algorithm: "aes256" });
    const p12Buf = Buffer.from(node_forge_1.default.asn1.toDer(p12).getBytes(), "binary");
    (0, placeholder_pdf_lib_1.pdflibAddPlaceholder)({
        pdfDoc: doc,
        reason: (o.reason || "I signed this document").slice(0, 120),
        contactInfo: who.email.slice(0, 120),
        name: (who.name || who.email).slice(0, 64),
        location: (o.location || "").slice(0, 80),
        subFilter: utils_1.SUBFILTER_ETSI_CADES_DETACHED,
        appName: "CVotter PDF tools",
        signatureLength: 16384,
    });
    const withPlaceholder = Buffer.from(await doc.save({ useObjectStreams: false }));
    try {
        return await new signpdf_1.SignPdf().sign(withPlaceholder, new signer_p12_1.P12Signer(p12Buf, { passphrase: pass }));
    }
    catch {
        throw new PdfSignError(500, "SIGN_FAILED", "The PDF could not be signed. Try again.");
    }
}
