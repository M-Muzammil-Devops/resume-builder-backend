import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";
import { PDFDocument, StandardFonts } from "pdf-lib";
import { PdfSignError, deleteSigningKeys, hasDigitalSignature, signCfg, signPdfDigital, sweepSigningKeys, userCertificate } from "./pdfSign";

const tmp = path.join(os.tmpdir(), `rb-sign-test-${process.pid}`);
signCfg.dir = path.join(tmp, "keys");
after(() => fs.rm(tmp, { recursive: true, force: true }));
const hasPdfsig = spawnSync("pdfsig", ["-v"]).status !== null;

async function samplePdf(): Promise<Buffer> {
  const d = await PDFDocument.create();
  const p = d.addPage([300, 200]);
  p.drawText("Contract", { x: 30, y: 150, size: 18, font: await d.embedFont(StandardFonts.Helvetica) });
  return Buffer.from(await d.save());
}

test("BUG-1665: self-signed PAdES signature, keys 0600 outside the repo, owner-scoped", async () => {
  const who = { name: "Test User", email: "test@example.com" };
  const signed = await signPdfDigital("user_abc123", who, await samplePdf(), { reason: "Approved" });
  assert.ok(signed.includes(Buffer.from("/ETSI.CAdES.detached")));
  assert.ok(signed.includes(Buffer.from("/ByteRange")));
  const st = await fs.stat(path.join(signCfg.dir, "user_abc123.key.pem"));
  assert.equal(st.mode & 0o777, 0o600);
  assert.equal((await fs.stat(signCfg.dir)).mode & 0o777, 0o700);
  // the same account reuses its certificate; another account gets its own
  const a = await userCertificate("user_abc123", who);
  const b = await userCertificate("user_other99", { name: "Other", email: "o@example.com" });
  assert.notEqual(a.fingerprint, b.fingerprint);
  assert.equal(a.subject, "Test User");
  assert.ok(!a.certPem.includes("PRIVATE KEY"));
  if (hasPdfsig) {
    const f = path.join(tmp, "signed.pdf");
    await fs.writeFile(f, signed);
    const out = spawnSync("pdfsig", [f]).stdout.toString();
    assert.match(out, /Signature is Valid/);
    assert.match(out, /Signer Certificate Common Name: Test User/);
    assert.match(out, /ETSI\.CAdES\.detached|PAdES/);
    // a changed byte after signing breaks the signature
    const bad = Buffer.from(signed);
    const i = bad.indexOf(Buffer.from("Contract"));
    if (i > 0) {
      bad[i] = 0x63;
      await fs.writeFile(f, bad);
      assert.doesNotMatch(spawnSync("pdfsig", [f]).stdout.toString(), /Signature is Valid/);
    }
  }
  void execFileSync;
});

test("BUG-1665: bad input and bad ids are refused", async () => {
  await assert.rejects(signPdfDigital("user_abc123", { name: "x", email: "x@y.z" }, Buffer.from("hello"), {}), (e: unknown) => e instanceof PdfSignError && e.code === "NOT_PDF");
  await assert.rejects(signPdfDigital("../../etc/passwd", { name: "x", email: "x@y.z" }, await samplePdf(), {}), (e: unknown) => e instanceof PdfSignError && e.code === "BAD_USER");
});

test("BUG-1734: an already-signed PDF is refused (signing again would break the first signature)", async () => {
  const who = { name: "Test User", email: "test@example.com" };
  const plain = await samplePdf();
  assert.equal(hasDigitalSignature(plain), false);
  const once = await signPdfDigital("user_abc123", who, plain, {});
  assert.equal(hasDigitalSignature(once), true);
  await assert.rejects(signPdfDigital("user_abc123", who, once, {}), (e: unknown) => e instanceof PdfSignError && e.code === "ALREADY_SIGNED" && e.status === 409);
});

test("BUG-1736: signing keys are deleted with the account, and swept for deleted accounts", async () => {
  const who = { name: "Gone User", email: "gone@example.com" };
  await userCertificate("user_gone01", who);
  await userCertificate("user_keep01", who);
  const has = async (id: string) => (await fs.readdir(signCfg.dir)).filter((f) => f.startsWith(id + ".")).length;
  assert.equal(await has("user_gone01"), 2);
  await deleteSigningKeys("user_gone01");
  assert.equal(await has("user_gone01"), 0);
  await deleteSigningKeys("user_gone01"); // missing files are fine
  await deleteSigningKeys("../../etc/passwd"); // bad ids are ignored
  await userCertificate("user_gone02", who);
  const n = await sweepSigningKeys(async (ids) => new Set(ids.filter((i) => i !== "user_gone02")));
  assert.equal(n, 1);
  assert.equal(await has("user_gone02"), 0);
  assert.equal(await has("user_keep01"), 2);
});
