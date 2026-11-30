import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { PdfServerError, newJobDir, officeMagicOk, pdfServerCfg, protectPdf, removeJobDir, repairPdf, sweepJobDirs, unlockPdf } from "./pdfServer";

pdfServerCfg.workDir = path.join(os.tmpdir(), `rb-pdf-test-${process.pid}`);
after(() => fs.rm(pdfServerCfg.workDir, { recursive: true, force: true }));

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
const hasQpdf = existsSync("/usr/bin/qpdf");

test("pdf server: office magic bytes match the extension", () => {
  const zip = Buffer.from([0x50, 0x4b, 3, 4, 0]);
  const ole = Buffer.from([0xd0, 0xcf, 0x11, 0xe0, 0xa1]);
  assert.ok(officeMagicOk("docx", zip));
  assert.ok(!officeMagicOk("docx", ole));
  assert.ok(officeMagicOk("xls", ole));
  assert.ok(!officeMagicOk("xlsx", Buffer.from("%PDF-1.7")));
  assert.ok(officeMagicOk("rtf", Buffer.from("{\\rtf1 hi}")));
  assert.ok(officeMagicOk("csv", Buffer.from("a,b\n1,2")));
  assert.ok(!officeMagicOk("csv", Buffer.from([0x61, 0, 0x62])));
  assert.ok(!officeMagicOk("exe", zip));
});

test("pdf server: job folders are private and removed", async () => {
  const dir = await newJobDir();
  assert.match(path.basename(dir), /^j[a-z0-9]+-[a-f0-9]{12}$/);
  // POSIX permissions only (Windows reports 0o666 / 0o777 for every folder)
  if (process.platform !== "win32") assert.equal((await fs.stat(dir)).mode & 0o777, 0o700);
  await removeJobDir(dir);
  assert.ok(!existsSync(dir));
  await removeJobDir("/etc"); // outside the work dir: ignored
  assert.ok(existsSync("/etc"));
});

test("pdf server: repair, protect, unlock with qpdf", { skip: !hasQpdf && "qpdf not installed" }, async () => {
  const dir = await newJobDir();
  try {
    const input = path.join(dir, "input.pdf");
    await fs.writeFile(input, BROKEN);
    const fixed = await repairPdf(dir, input);
    const fixedBytes = await fs.readFile(fixed);
    assert.ok(fixedBytes.subarray(0, 5).toString() === "%PDF-");
    await fs.writeFile(input, fixedBytes);

    const locked = await protectPdf(dir, input, { password: "s3cret pass", allowPrint: true, allowCopy: false, allowEdit: false });
    const lockedBytes = await fs.readFile(locked);
    assert.ok(lockedBytes.includes(Buffer.from("/Encrypt")));
    await fs.writeFile(input, lockedBytes);

    await assert.rejects(unlockPdf(dir, input, "wrong"), (e: unknown) => e instanceof PdfServerError && e.code === "WRONG_PASSWORD");
    const open = await unlockPdf(dir, input, "s3cret pass");
    assert.equal(open.wasLocked, true);
    assert.ok(!(await fs.readFile(open.file)).includes(Buffer.from("/Encrypt")));
    // Password files never stay on disk.
    assert.ok(!existsSync(path.join(dir, "pw.txt")) && !existsSync(path.join(dir, "args.txt")));

    await fs.writeFile(input, "not a pdf at all");
    await assert.rejects(repairPdf(dir, input), (e: unknown) => e instanceof PdfServerError && e.code === "NOT_PDF");
  } finally {
    await removeJobDir(dir);
  }
});

test("pdf server: sweeper removes old job folders only (BUG-1625)", async () => {
  const oldDir = await newJobDir();
  const freshDir = await newJobDir();
  await fs.writeFile(path.join(oldDir, "input.pdf"), "x");
  const other = path.join(pdfServerCfg.workDir, "keep-me");
  await fs.mkdir(other, { recursive: true });
  const old = new Date(Date.now() - 60 * 60_000);
  await fs.utimes(oldDir, old, old);
  await fs.utimes(other, old, old);
  const n = await sweepJobDirs();
  assert.ok(n >= 1);
  assert.ok(!existsSync(oldDir), "old job folder removed");
  assert.ok(existsSync(freshDir), "fresh job folder kept");
  assert.ok(existsSync(other), "non-job folder ignored");
  await removeJobDir(freshDir);
  await fs.rm(other, { recursive: true, force: true });
  // a path that only looks like a job folder outside the work dir is ignored
  await removeJobDir(path.join(os.tmpdir(), "jabc-0123456789ab"));
});
