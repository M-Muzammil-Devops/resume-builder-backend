import test from "node:test";
import assert from "node:assert/strict";
import { PDF_TOOL_DEFS, checkPdfTask, defaultPdfToolSettings, normalizePdfToolSettings } from "./pdfTools";

const MB = 1024 * 1024;

test("pdf tools: 24 tools, all live; only qpdf / LibreOffice tools run on the server", () => {
  assert.equal(PDF_TOOL_DEFS.length, 24);
  assert.ok(PDF_TOOL_DEFS.every((t) => t.live));
  const server = PDF_TOOL_DEFS.filter((t) => t.kind === "server").map((t) => t.id).sort();
  assert.deepEqual(server, ["excel-to-pdf", "protect", "repair", "unlock", "word-to-pdf"]);
  const d = defaultPdfToolSettings();
  assert.equal(d.tools["word-to-pdf"].free.maxMb, 10, "server tools: smaller Free files");
  assert.equal(d.tools.compare.free.maxFiles, 2);
  assert.equal(d.tools.compare.pro.maxFiles, 2);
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
  const big = checkPdfTask(s, "free", "word-to-pdf", [12 * MB], 0);
  assert.equal(!big.ok && big.reason, "file_size");
  assert.equal(checkPdfTask(s, "pro", "word-to-pdf", [12 * MB], 0).ok, true);
  assert.equal(!checkPdfTask(s, "free", "compress", [MB], 0).ok, true);
  s.tools.crop.enabled = false;
  const off = checkPdfTask(s, "admin", "crop", [MB], 0);
  assert.equal(!off.ok && off.reason, "disabled");
  s.tools.rotate.free.perHour = 0;
  assert.equal(checkPdfTask(s, "free", "rotate", [MB], 10000).ok, true, "0 = unlimited");
});

test("pdf tools: Edit Text is Free by default; the admin switch makes it Pro-only (BUG-1601)", () => {
  const d = defaultPdfToolSettings();
  assert.equal(d.features.editTextProOnly, false);
  assert.equal(checkPdfTask(d, "free", "pdf-editor", [MB], 0, "edit-text").ok, true, "Free may edit text by default");
  const s = normalizePdfToolSettings({ tools: {}, features: { editTextProOnly: true } });
  assert.equal(s.features.editTextProOnly, true);
  const free = checkPdfTask(s, "free", "pdf-editor", [MB], 0, "edit-text");
  assert.equal(!free.ok && free.reason, "pro_feature");
  assert.equal(checkPdfTask(s, "free", "pdf-editor", [MB], 0).ok, true, "adding items stays Free");
  assert.equal(checkPdfTask(s, "pro", "pdf-editor", [MB], 0, "edit-text").ok, true);
  assert.equal(checkPdfTask(s, "admin", "pdf-editor", [MB], 0, "edit-text").ok, true);
  // still under the normal hourly limit
  const h = checkPdfTask(d, "free", "pdf-editor", [MB], d.tools["pdf-editor"].free.perHour, "edit-text");
  assert.equal(!h.ok && h.reason, "hourly");
  assert.equal(normalizePdfToolSettings({ features: { editTextProOnly: "yes" } }).features.editTextProOnly, false, "bad value -> default");
});

test("BUG-1753: Pro takes at most 20 files per task; Free limits unchanged", () => {
  const d = defaultPdfToolSettings();
  for (const id of ["merge", "jpg-to-pdf", "scan", "rotate", "page-numbers", "watermark"]) assert.equal(d.tools[id].pro.maxFiles, 20, id);
  assert.equal(d.tools.compare.pro.maxFiles, 2);
  assert.equal(d.tools.merge.free.maxFiles, 10);
  assert.equal(d.tools["jpg-to-pdf"].free.maxFiles, 20);
  assert.equal(d.tools.rotate.free.maxFiles, 1);
  // an old stored value over the cap is lowered; a lower admin value is kept
  const v = normalizePdfToolSettings({ tools: { merge: { enabled: true, free: { maxMb: 25, maxFiles: 10, perHour: 10 }, pro: { maxMb: 100, maxFiles: 50, perHour: 200 } }, rotate: { enabled: true, free: { maxMb: 25, maxFiles: 1, perHour: 10 }, pro: { maxMb: 100, maxFiles: 10, perHour: 200 } } } });
  assert.equal(v.tools.merge.pro.maxFiles, 20);
  assert.equal(v.tools.rotate.pro.maxFiles, 10);
  const MBs = Array.from({ length: 21 }, () => 1024);
  const r = checkPdfTask(v, "pro", "merge", MBs, 0);
  assert.equal(r.ok, false);
  assert.match((r as { message: string }).message, /up to 20 files per task/);
  assert.equal(checkPdfTask(v, "pro", "merge", MBs.slice(0, 20), 0).ok, true);
});
