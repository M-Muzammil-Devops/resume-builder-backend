/**
 * BUG-1665: certificate-based (PAdES, ETSI.CAdES.detached) signatures with a SELF-SIGNED certificate.
 *
 * - One certificate per account, made on first use: RSA-2048 key + X.509 (CN = the user's name,
 *   O = "ResumeBuilder self-signed", 3 years). PDF readers show the signer as "not trusted /
 *   unknown issuer" unless the user trusts the certificate; the signature still proves the file
 *   was not changed after signing.
 * - Keys live OUTSIDE the repository in PDF_SIGN_DIR (default /var/lib/rb-sign): folder 0700, one
 *   file per user `<id>.key.pem` / `<id>.cert.pem`, mode 0600. They are never logged, printed,
 *   returned by the API or committed (the folder is also git-ignored if pointed inside the repo).
 * - Signing runs on the server and only ever with the caller's own key (owner-scoped).
 */
import { createHash, generateKeyPairSync, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import forge from "node-forge";
import { PDFDocument } from "pdf-lib";
import { SignPdf } from "@signpdf/signpdf";
import { P12Signer } from "@signpdf/signer-p12";
import { pdflibAddPlaceholder } from "@signpdf/placeholder-pdf-lib";
import { SUBFILTER_ETSI_CADES_DETACHED } from "@signpdf/utils";

export const signCfg = {
  dir: process.env.PDF_SIGN_DIR || "/var/lib/rb-sign",
};

export class PdfSignError extends Error {
  constructor(
    public status: number,
    public code: string,
    message: string
  ) {
    super(message);
  }
}

const safeId = (id: string) => {
  if (!/^[A-Za-z0-9_-]{6,64}$/.test(id)) throw new PdfSignError(400, "BAD_USER", "Unknown account.");
  return id;
};

async function ensureDir() {
  await fs.mkdir(signCfg.dir, { recursive: true, mode: 0o700 });
  await fs.chmod(signCfg.dir, 0o700);
}

async function writeSecret(file: string, data: string) {
  const tmp = `${file}.${randomBytes(6).toString("hex")}.tmp`;
  await fs.writeFile(tmp, data, { mode: 0o600, flag: "wx" });
  await fs.rename(tmp, file);
}

export type SignerInfo = { name: string; email: string };

/** The user's key + self-signed certificate (made once). Returns PEMs (kept in memory only). */
async function userCert(userId: string, who: SignerInfo): Promise<{ keyPem: string; certPem: string; fingerprint: string }> {
  const id = safeId(userId);
  await ensureDir();
  const keyFile = path.join(signCfg.dir, `${id}.key.pem`);
  const certFile = path.join(signCfg.dir, `${id}.cert.pem`);
  if (!existsSync(keyFile) || !existsSync(certFile)) {
    const { privateKey, publicKey } = generateKeyPairSync("rsa", { modulusLength: 2048 });
    const keyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
    const cert = forge.pki.createCertificate();
    cert.publicKey = forge.pki.publicKeyFromPem(publicKey.export({ type: "spki", format: "pem" }).toString());
    cert.serialNumber = "01" + randomBytes(15).toString("hex");
    const now = new Date();
    cert.validity.notBefore = new Date(now.getTime() - 5 * 60_000);
    cert.validity.notAfter = new Date(now.getTime() + 3 * 365 * 24 * 3600_000);
    const attrs = [
      { name: "commonName", value: (who.name || who.email).slice(0, 64) },
      { name: "organizationName", value: "ResumeBuilder self-signed" },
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
    cert.sign(forge.pki.privateKeyFromPem(keyPem), forge.md.sha256.create());
    await writeSecret(keyFile, keyPem);
    await writeSecret(certFile, forge.pki.certificateToPem(cert));
  }
  const keyPem = await fs.readFile(keyFile, "utf8");
  const certPem = await fs.readFile(certFile, "utf8");
  const der = forge.asn1.toDer(forge.pki.certificateToAsn1(forge.pki.certificateFromPem(certPem))).getBytes();
  const fingerprint = createHash("sha256").update(Buffer.from(der, "binary")).digest("hex").toUpperCase().match(/.{2}/g)!.join(":");
  return { keyPem, certPem, fingerprint };
}

/** Public part only (shown in the UI so a user can check / trust it). */
export async function userCertificate(userId: string, who: SignerInfo): Promise<{ certPem: string; fingerprint: string; subject: string; notAfter: string }> {
  const c = await userCert(userId, who);
  const cert = forge.pki.certificateFromPem(c.certPem);
  return { certPem: c.certPem, fingerprint: c.fingerprint, subject: String(cert.subject.getField("CN")?.value ?? ""), notAfter: cert.validity.notAfter.toISOString() };
}

/** Sign a PDF (bytes) with the user's own self-signed certificate. */
/** BUG-1734: a signed PDF has a signature dictionary with a /ByteRange (any signer, any tool). */
export function hasDigitalSignature(pdf: Buffer): boolean {
  return /\/ByteRange\s*\[/.test(pdf.toString("latin1"));
}

/** BUG-1736: removes the account's signing key and certificate (account deleted). Missing files are fine. */
export async function deleteSigningKeys(userId: string): Promise<void> {
  let id: string;
  try {
    id = safeId(userId);
  } catch {
    return;
  }
  await Promise.all([`${id}.key.pem`, `${id}.cert.pem`].map((f) => fs.rm(path.join(signCfg.dir, f), { force: true })));
}

/** BUG-1736: removes keys of accounts that no longer exist or were deleted (startup + daily). Returns how many accounts. */
export async function sweepSigningKeys(isLive: (ids: string[]) => Promise<Set<string>>): Promise<number> {
  let names: string[];
  try {
    names = await fs.readdir(signCfg.dir);
  } catch {
    return 0;
  }
  const ids = [...new Set(names.map((n) => /^([A-Za-z0-9_-]{6,64})\.(?:key|cert)\.pem$/.exec(n)?.[1]).filter((x): x is string => Boolean(x)))];
  if (!ids.length) return 0;
  const live = await isLive(ids);
  const gone = ids.filter((id) => !live.has(id));
  for (const id of gone) await deleteSigningKeys(id);
  return gone.length;
}

export async function signPdfDigital(userId: string, who: SignerInfo, pdf: Buffer, o: { reason?: string; location?: string }): Promise<Buffer> {
  if (!/^(?:\xef\xbb\xbf)?[\s\0]{0,64}%PDF-/.test(pdf.subarray(0, 80).toString("latin1"))) throw new PdfSignError(422, "NOT_PDF", "This file is not a PDF.");
  let doc: PDFDocument;
  try {
    doc = await PDFDocument.load(pdf, { updateMetadata: false });
  } catch (err) {
    if (/encrypt/i.test(String(err))) throw new PdfSignError(422, "ENCRYPTED", "This PDF has a password. Unlock it first.");
    throw new PdfSignError(422, "BAD_PDF", "This PDF could not be read. It may be damaged; try Repair PDF first.");
  }
  if (doc.isEncrypted) throw new PdfSignError(422, "ENCRYPTED", "This PDF has a password. Unlock it first.");
  // BUG-1734: saving the file again breaks a signature that is already in it (no incremental update yet).
  if (hasDigitalSignature(pdf)) throw new PdfSignError(409, "ALREADY_SIGNED", "This PDF already has a digital signature. Signing it again would make that signature invalid, so it was not signed.");
  const { keyPem, certPem } = await userCert(userId, who);
  // in-memory PKCS#12 with a one-time passphrase (never stored)
  const pass = randomBytes(24).toString("base64url");
  const p12 = forge.pkcs12.toPkcs12Asn1(forge.pki.privateKeyFromPem(keyPem), [forge.pki.certificateFromPem(certPem)], pass, { algorithm: "aes256" });
  const p12Buf = Buffer.from(forge.asn1.toDer(p12).getBytes(), "binary");
  pdflibAddPlaceholder({
    pdfDoc: doc,
    reason: (o.reason || "I signed this document").slice(0, 120),
    contactInfo: who.email.slice(0, 120),
    name: (who.name || who.email).slice(0, 64),
    location: (o.location || "").slice(0, 80),
    subFilter: SUBFILTER_ETSI_CADES_DETACHED,
    appName: "ResumeBuilder PDF tools",
    signatureLength: 16384,
  });
  const withPlaceholder = Buffer.from(await doc.save({ useObjectStreams: false }));
  try {
    return await new SignPdf().sign(withPlaceholder, new P12Signer(p12Buf, { passphrase: pass }));
  } catch {
    throw new PdfSignError(500, "SIGN_FAILED", "The PDF could not be signed. Try again.");
  }
}
