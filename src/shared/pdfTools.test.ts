import test from "node:test";
import assert from "node:assert/strict";
import { PDF_TOOL_DEFS, checkPdfTask, defaultPdfToolSettings, normalizePdfToolSettings } from "./pdfTools";

const MB = 1024 * 1024;

test("pdf tools: 24 tools, Batch A browser tools are live", () => {
  assert.equal(PDF_TOOL_DEFS.length, 24);
  const live = PDF_TOOL_DEFS.filter((t) => t.live).map((t) => t.id).sort();
  assert.deepEqual(live, ["crop", "extract-pages", "jpg-to-pdf", "merge", "organize", "page-numbers", "pdf-to-jpg", "remove-pages", "rotate", "split", "watermark"]);
  assert.ok(PDF_TOOL_DEFS.filter((t) => t.live).every((t) => t.kind === "browser"));
  for (const gone of ["compress", "ocr", "redact", "html-to-pdf", "pdf-to-pdfa", "powerpoint-to-pdf"]) assert.ok(!PDF_TOOL_DEFS.some((t) => t.id === gone));
});

test("pdf tools: normalize keeps good values and drops bad ones", () => {
  const v = normalizePdfToolSettings({ tools: { merge: { enabled: false, free: { maxMb: 5, maxFiles: 3, perHour: -1 } }, split: { free: { maxFiles: 9 } }, nope: {} } });
  const d = defaultPdfToolSettings();
  assert.equal(v.tools.merge.enabled, false);
  assert.equal(v.tools.merge.free.maxMb, 5);
  assert.equal(v.tools.merge.free.maxFiles, 3);
  assert.equal(v.tools.merge.free.perHour, d.tools.merge.free.perHour);
  assert.equal(v.tools.split.free.maxFiles, 1, "single-file tools always take 1 file");
  assert.equal(v.tools.nope, undefined);
  assert.deepEqual(normalizePdfToolSettings(null), d);
});

test("pdf tools: free vs pro vs admin checks", () => {
  const s = defaultPdfToolSettings();
  assert.deepEqual(checkPdfTask(s, "free", "merge", [MB, MB], 0), { ok: true });
  const files = checkPdfTask(s, "free", "merge", Array(11).fill(MB), 0);
  assert.equal(files.ok, false);
  assert.equal(!files.ok && files.reason, "files");
  assert.equal(checkPdfTask(s, "pro", "merge", Array(11).fill(MB), 0).ok, true);
  const size = checkPdfTask(s, "free", "split", [30 * MB], 0);
  assert.equal(!size.ok && size.reason, "file_size");
  assert.equal(checkPdfTask(s, "pro", "split", [30 * MB], 0).ok, true);
  const hourly = checkPdfTask(s, "free", "rotate", [MB], s.tools.rotate.free.perHour);
  assert.equal(!hourly.ok && hourly.reason, "hourly");
  assert.equal(checkPdfTask(s, "admin", "rotate", [400 * MB], 9999).ok, true);
  const soon = checkPdfTask(s, "pro", "word-to-pdf", [MB], 0);
  assert.equal(!soon.ok && soon.reason, "not_live");
  assert.equal(!checkPdfTask(s, "free", "compress", [MB], 0).ok, true);
  s.tools.crop.enabled = false;
  const off = checkPdfTask(s, "admin", "crop", [MB], 0);
  assert.equal(!off.ok && off.reason, "disabled");
  s.tools.rotate.free.perHour = 0;
  assert.equal(checkPdfTask(s, "free", "rotate", [MB], 10000).ok, true, "0 = unlimited");
});
