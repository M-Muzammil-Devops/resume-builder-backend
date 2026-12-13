import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { after, test } from "node:test";

import { PDF_PASSWORD_MAX, PdfServerError, checkOutput, pdfPasswordTooLong, newJobDir, officeMagicOk, pdfServerCfg, protectPdf, qpdfForTest, qpdfLimits, removeJobDir, repairPdf, sweepJobDirs, unlockPdf } from "./pdfServer";
import zlib from "node:zlib";
import { PDFDocument, PDFName } from "pdf-lib";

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

/** BUG-1880 (QA RP-02): a 3-page ReportLab PDF cut at 60%. qpdf 12.2 "repaired" it into a 1.2 KB file with no /Root. */
const TRUNCATED_B64 =
  "JVBERi0xLjMKJZOMi54gUmVwb3J0TGFiIEdlbmVyYXRlZCBQREYgZG9jdW1lbnQgKG9wZW5zb3VyY2UpCjEgMCBvYmoKPDwKL0YxIDIgMCBSIC9GMiAzIDAgUiAvRjMgNCAwIFIKPj4KZW5kb2JqCjIgMCBvYmoKPDwKL0Jhc2VGb250IC9IZWx2ZXRpY2EgL0VuY29kaW5nIC9XaW5BbnNpRW5jb2RpbmcgL05hbWUgL0YxIC9TdWJ0eXBlIC9UeXBlMSAvVHlwZSAvRm9udAo+PgplbmRvYmoKMyAwIG9iago8PAovQmFzZUZvbnQgL0hlbHZldGljYS1Cb2xkIC9FbmNvZGluZyAvV2luQW5zaUVuY29kaW5nIC9OYW1lIC9GMiAvU3VidHlwZSAvVHlwZTEgL1R5cGUgL0ZvbnQKPj4KZW5kb2JqCjQgMCBvYmoKPDwKL0Jhc2VGb250IC9UaW1lcy1Sb21hbiAvRW5jb2RpbmcgL1dpbkFuc2lFbmNvZGluZyAvTmFtZSAvRjMgL1N1YnR5cGUgL1R5cGUxIC9UeXBlIC9Gb250Cj4+CmVuZG9iago1IDAgb2JqCjw8Ci9Db250ZW50cyAxMSAwIFIgL01lZGlhQm94IFsgMCAwIDU5NS4yNzU2IDg0MS44ODk4IF0gL1BhcmVudCAxMCAwIFIgL1Jlc291cmNlcyA8PAovRm9udCAxIDAgUiAvUHJvY1NldCBbIC9QREYgL1RleHQgL0ltYWdlQiAvSW1hZ2VDIC9JbWFnZUkgXQo+PiAvUm90YXRlIDAgL1RyYW5zIDw8Cgo+PiAKICAvVHlwZSAvUGFnZQo+PgplbmRvYmoKNiAwIG9iago8PAovQ29udGVudHMgMTIgMCBSIC9NZWRpYUJveCBbIDAgMCA1OTUuMjc1NiA4NDEuODg5OCBdIC9QYXJlbnQgMTAgMCBSIC9SZXNvdXJjZXMgPDwKL0ZvbnQgMSAwIFIgL1Byb2NTZXQgWyAvUERGIC9UZXh0IC9JbWFnZUIgL0ltYWdlQyAvSW1hZ2VJIF0KPj4gL1JvdGF0ZSAwIC9UcmFucyA8PAoKPj4gCiAgL1R5cGUgL1BhZ2UKPj4KZW5kb2JqCjcgMCBvYmoKPDwKL0NvbnRlbnRzIDEzIDAgUiAvTWVkaWFCb3ggWyAwIDAgNTk1LjI3NTYgODQxLjg4OTggXSAvUGFyZW50IDEwIDAgUiAvUmVzb3VyY2VzIDw8Ci9Gb250IDEgMCBSIC9Qcm9jU2V0IFsgL1BERiAvVGV4dCAvSW1hZ2VCIC9JbWFnZUMgL0ltYWdlSSBdCj4+IC9Sb3RhdGUgMCAvVHJhbnMgPDwKCj4+IAogIC9UeXBlIC9QYWdlCj4+CmVuZG9iago4IDAgb2JqCjw8Ci9QYWdlTW9kZSAvVXNlTm9uZSAvUGFnZXMgMTAgMCBSIC9UeXBlIC9DYXRhbG9nCj4+CmVuZG9iago5IDAgb2JqCjw8Ci9BdXRob3IgKFFBIFBhcml0eSkgL0NyZWF0aW9uRGF0ZSAoRDoyMDAwMDEwMTAwMDAwMCswMCcwMCcpIC9DcmVhdG9yIChhbm9ueW1vdXMpIC9LZXl3b3JkcyAoKSAvTW9kRGF0ZSAoRDoyMDAwMDEwMTAwMDAwMCswMCcwMCcpIC9Qcm9kdWNlciAoUmVwb3J0TGFiIFBERiBMaWJyYXJ5IC0gXChvcGVuc291cmNlXCkpIAogIC9TdWJqZWN0ICh1bnNwZWNpZmllZCkgL1RpdGxlIChTYW1wbGUgVGhyZWUpIC9UcmFwcGVkIC9GYWxzZQo+PgplbmRvYmoKMTAgMCBvYmoKPDwKL0NvdW50IDMgL0tpZHMgWyA1IDAgUiA2IDAgUiA3IDAgUiBdIC9UeXBlIC9QYWdlcwo+PgplbmRvYmoKMTEgMCBvYmoKPDwKL0ZpbHRlciBbIC9BU0NJSTg1RGVjb2RlIC9GbGF0ZURlY29kZSBdIC9MZW5ndGggNTMxCj4+CnN0cmVhbQpHYXVJNjpKXiIpJjRjM2YnWWJrbCwnXytOUzhfXS5oLEE3UUtYY11wUFg9LEhaV21FV0g7IkdpTil0QDknV0o0KUJWJF87XiIqPU0vZkopYD5OITAxa3E8KW1STFxCY0xMdSswYyJwV3RuQDZkKkZJaDhZUFFtaFdVOG1KY2JuYGVjbTw2NyRCUHJTQkVJclZOTVdxK1NLMDtcRkxNJE5HZkRec21TXWQ1LU10Sl4+Uz5GJTZeQ1RZbDRnJ1M+RUpMXUhfVkpZNHMrQzpvJWV1TjJEcV5PamgiN1dLYkk1JGdUITMiWj5Ca3Q2bSpnX0tZXVtcVFx0TFMqPTkwYGhFKjdHZUFnTUM2IlA+MlQ+cU5pZSQjSEdDPzNzOydZIzVNa0NGTj1dIVhDL1VWJC1LaVkkKS51VWcwXlswJGRcM1BoUDVZZTtLUk5qWFRMMi5GbFYsO0Q7ImtRaC1WUjkpV2NnMUpCNipOXFxNOiQ+L1ZKMFZzSFVPO1hxRjBPJS9lPUssYFs4XStaMEBAIjgiP1YxZDY3TjA5PSVIQyYhYF8kXiNPO1hxRjBfVW9DOGUjOiIpNWJuO1ZUXmBqTC9GS1pwMig2aCNqRjBLIjpWP2FtTDxMIURmNCFBTFZYUExjIkg6KlMkJGwtNUEvaTZdYScyRE8xUlU1KiRWUTclWSUvU0FwYy5oX1gmIyNXQmYmfj5lbmRzdHJlYW0KZW5kb2JqCjEyIDAgb2JqCjw8Ci9GaWx0ZXIgWyAvQVNDSUk4NURlY29kZSAvRmxhdGVEZWNvZGUgXSAvTGVuZ3RoIDUzMAo+PgpzdHJlYW0KR2F1STY6Sl4iKSY0YzNmJ1lia2wsJ18rTlM4X10uaCxBN1FLWGNdcFBYPSxIWldtRVdIOyJHaU4pdEA5J1dJKF5DN1pxPV4iKj1NL2ZKKWA+TiEwMWtxPCltUkxcQmNMTHUrMGMicFd0bkA2ZCpGSWg4WVBRbWhXVThtSmNibmBlY208Njc=";
const npages = (file: string) => {
  const r = spawnSync(pdfServerCfg.qpdf, ["--show-npages", "--", file]);
  return r.status === 0 ? Number(String(r.stdout).trim()) : -1;
};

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

test("BUG-1628: %PDF- must be at the start (BOM / whitespace allowed)", async () => {
  const { PDF_MAGIC } = await import("./pdfServer");
  assert.equal(PDF_MAGIC(Buffer.from("%PDF-1.7\n")), true);
  assert.equal(PDF_MAGIC(Buffer.from("\ufeff%PDF-1.4", "utf8")), true);
  assert.equal(PDF_MAGIC(Buffer.from("\r\n  %PDF-1.4")), true);
  assert.equal(PDF_MAGIC(Buffer.from("<html>junk %PDF-1.4")), false);
  assert.equal(PDF_MAGIC(Buffer.from("x".repeat(500) + "%PDF-1.4")), false);
});

test("BUG-1681: protect with a permissions password and separate comment / form / assembly rights", { skip: !hasQpdf && "qpdf not installed" }, async () => {
  const { execFileSync } = await import("node:child_process");
  const dir = await newJobDir();
  try {
    const input = path.join(dir, "input.pdf");
    await fs.writeFile(input, BROKEN);
    await fs.writeFile(input, await fs.readFile(await repairPdf(dir, input)));
    const out = await protectPdf(dir, input, { password: "open pass", ownerPassword: "owner pass", allowPrint: false, allowCopy: false, allowEdit: false, allowComments: true, allowForms: true, allowAssemble: false });
    const info = execFileSync("qpdf", ["--show-encryption", "--password=owner pass", out]).toString();
    assert.match(info, /Supplied password is owner password/);
    assert.match(info, /modify annotations: allowed/);
    assert.match(info, /modify forms: allowed/);
    assert.match(info, /modify document assembly: not allowed/);
    assert.match(info, /modify other: not allowed/);
    assert.match(info, /print high resolution: not allowed/);
  } finally {
    await removeJobDir(dir);
  }
});

// BUG-1624: qpdf runs under prlimit; a decompression bomb hits the file-size cap instead of the disk.
test("BUG-1624 qpdf is capped (memory, output size, CPU)", { skip: !existsSync("/usr/bin/prlimit") || !existsSync(pdfServerCfg.qpdf) }, async () => {
  const lim = qpdfLimits();
  assert.ok(lim.some((a) => a.startsWith("--as=")) && lim.some((a) => a.startsWith("--fsize=")) && lim.some((a) => a.startsWith("--cpu=")));
  const doc = await PDFDocument.create();
  const pg = doc.addPage([200, 200]);
  const bomb = doc.context.register(doc.context.stream(zlib.deflateSync(Buffer.alloc(40 * 1024 * 1024)), { Filter: "FlateDecode" }));
  pg.node.set(PDFName.of("Contents"), bomb);
  const bytes = await doc.save({ useObjectStreams: false });
  assert.ok(bytes.length < 200 * 1024, `bomb is small: ${bytes.length}`);
  const dir = await newJobDir();
  const saved = pdfServerCfg.outMaxMb;
  try {
    const input = path.join(dir, "in.pdf");
    await fs.writeFile(input, bytes);
    pdfServerCfg.outMaxMb = 8;
    await assert.rejects(qpdfForTest(dir, ["--stream-data=uncompress", "--", input, path.join(dir, "out.pdf")]), (e: unknown) => e instanceof PdfServerError && e.code === "PDF_TOO_COMPLEX");
    assert.equal(existsSync(path.join(dir, "out.pdf")), false, "partial output removed");
    pdfServerCfg.outMaxMb = 64;
    const ok = await qpdfForTest(dir, ["--stream-data=uncompress", "--", input, path.join(dir, "out.pdf")]);
    assert.ok(ok.code === 0 || ok.code === 3);
    pdfServerCfg.outMaxMb = 8;
    await assert.rejects(checkOutput(path.join(dir, "out.pdf")), (e: unknown) => e instanceof PdfServerError && e.code === "PDF_TOO_COMPLEX");
  } finally {
    pdfServerCfg.outMaxMb = saved;
    await removeJobDir(dir);
  }
});

test("BUG-1733: passwords are limited to 127 UTF-8 bytes (AES-256 R6), and a 127-byte password opens", { skip: !hasQpdf && "qpdf not installed" }, async () => {
  assert.equal(PDF_PASSWORD_MAX, 127);
  assert.equal(pdfPasswordTooLong("Q".repeat(127)), false);
  assert.equal(pdfPasswordTooLong("Q".repeat(127) + "!"), true);
  assert.equal(pdfPasswordTooLong("پ".repeat(63)), false); // 126 bytes
  assert.equal(pdfPasswordTooLong("پ".repeat(64)), true); // 128 bytes
  const dir = await newJobDir();
  try {
    const d = await PDFDocument.create();
    d.addPage([200, 200]);
    const input = path.join(dir, "in.pdf");
    await fs.writeFile(input, await d.save());
    const pw = "Q".repeat(126) + "!";
    const out = await protectPdf(dir, input, { password: pw, allowPrint: true, allowCopy: true, allowEdit: true });
    const r = spawnSync("qpdf", ["--password=" + pw, "--check", out]);
    assert.equal(r.status, 0, r.stdout.toString() + r.stderr.toString());
  } finally {
    await removeJobDir(dir);
  }
});

test("BUG-1880: repair never returns a broken PDF (truncated -> REPAIR_FAILED; valid / repairable -> pages kept)", { skip: !hasQpdf && "qpdf not installed" }, async () => {
  const dir = await newJobDir();
  try {
    const input = path.join(dir, "input.pdf");
    const out = path.join(dir, "out.pdf");
    const doc = await PDFDocument.create();
    for (let i = 1; i <= 3; i++) doc.addPage([200, 200]).drawText("page " + i, { x: 20, y: 100 });
    const valid = Buffer.from(await doc.save());
    await fs.writeFile(input, valid);
    assert.equal(npages(await repairPdf(dir, input)), 3, "valid PDF keeps its 3 pages");
    await fs.writeFile(input, BROKEN);
    assert.equal(npages(await repairPdf(dir, input)), 1, "bad xref offsets are still repaired");

    await fs.writeFile(input, Buffer.from(TRUNCATED_B64, "base64"));
    await assert.rejects(repairPdf(dir, input), (e: unknown) => e instanceof PdfServerError && e.status === 422 && e.code === "REPAIR_FAILED");
    assert.ok(!existsSync(out), "no broken output left behind");

    // Any cut: a clean REPAIR_FAILED or a PDF that opens with pages, never a broken 200.
    for (const cut of [0.3, 0.45, 0.6, 0.75, 0.9]) {
      await fs.writeFile(input, valid.subarray(0, Math.floor(valid.length * cut)));
      try {
        assert.ok(npages(await repairPdf(dir, input)) > 0, "cut " + cut + ": output opens");
      } catch (e) {
        assert.ok(e instanceof PdfServerError && e.code === "REPAIR_FAILED", "cut " + cut + ": " + String(e));
      }
    }
  } finally {
    await removeJobDir(dir);
  }
});
