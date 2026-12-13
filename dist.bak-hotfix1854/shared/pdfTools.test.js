"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const pdfTools_1 = require("./pdfTools");
const MB = 1024 * 1024;
(0, node_test_1.default)("pdf tools: 24 tools, all live; only qpdf / LibreOffice tools run on the server", () => {
    strict_1.default.equal(pdfTools_1.PDF_TOOL_DEFS.length, 24);
    strict_1.default.ok(pdfTools_1.PDF_TOOL_DEFS.every((t) => t.live));
    const server = pdfTools_1.PDF_TOOL_DEFS.filter((t) => t.kind === "server").map((t) => t.id).sort();
    strict_1.default.deepEqual(server, ["excel-to-pdf", "protect", "repair", "unlock", "word-to-pdf"]);
    const d = (0, pdfTools_1.defaultPdfToolSettings)();
    strict_1.default.equal(d.tools["word-to-pdf"].free.maxMb, 10, "server tools: smaller Free files");
    strict_1.default.equal(d.tools.compare.free.maxFiles, 2);
    strict_1.default.equal(d.tools.compare.pro.maxFiles, 2);
    for (const gone of ["compress", "ocr", "redact", "html-to-pdf", "pdf-to-pdfa", "powerpoint-to-pdf"])
        strict_1.default.ok(!pdfTools_1.PDF_TOOL_DEFS.some((t) => t.id === gone));
});
(0, node_test_1.default)("pdf tools: normalize keeps good values and drops bad ones", () => {
    const v = (0, pdfTools_1.normalizePdfToolSettings)({ tools: { merge: { enabled: false, free: { maxMb: 5, maxFiles: 3, perHour: -1 } }, split: { free: { maxFiles: 9 } }, nope: {} } });
    const d = (0, pdfTools_1.defaultPdfToolSettings)();
    strict_1.default.equal(v.tools.merge.enabled, false);
    strict_1.default.equal(v.tools.merge.free.maxMb, 5);
    strict_1.default.equal(v.tools.merge.free.maxFiles, 3);
    strict_1.default.equal(v.tools.merge.free.perHour, d.tools.merge.free.perHour);
    strict_1.default.equal(v.tools.split.free.maxFiles, 1, "single-file tools always take 1 file");
    strict_1.default.equal(v.tools.nope, undefined);
    strict_1.default.deepEqual((0, pdfTools_1.normalizePdfToolSettings)(null), d);
});
(0, node_test_1.default)("pdf tools: free vs pro vs admin checks", () => {
    const s = (0, pdfTools_1.defaultPdfToolSettings)();
    strict_1.default.deepEqual((0, pdfTools_1.checkPdfTask)(s, "free", "merge", [MB, MB], 0), { ok: true });
    const files = (0, pdfTools_1.checkPdfTask)(s, "free", "merge", Array(11).fill(MB), 0);
    strict_1.default.equal(files.ok, false);
    strict_1.default.equal(!files.ok && files.reason, "files");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "pro", "merge", Array(11).fill(MB), 0).ok, true);
    const size = (0, pdfTools_1.checkPdfTask)(s, "free", "split", [30 * MB], 0);
    strict_1.default.equal(!size.ok && size.reason, "file_size");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "pro", "split", [30 * MB], 0).ok, true);
    const hourly = (0, pdfTools_1.checkPdfTask)(s, "free", "rotate", [MB], s.tools.rotate.free.perHour);
    strict_1.default.equal(!hourly.ok && hourly.reason, "hourly");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "admin", "rotate", [400 * MB], 9999).ok, true);
    const big = (0, pdfTools_1.checkPdfTask)(s, "free", "word-to-pdf", [12 * MB], 0);
    strict_1.default.equal(!big.ok && big.reason, "file_size");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "pro", "word-to-pdf", [12 * MB], 0).ok, true);
    strict_1.default.equal(!(0, pdfTools_1.checkPdfTask)(s, "free", "compress", [MB], 0).ok, true);
    s.tools.crop.enabled = false;
    const off = (0, pdfTools_1.checkPdfTask)(s, "admin", "crop", [MB], 0);
    strict_1.default.equal(!off.ok && off.reason, "disabled");
    s.tools.rotate.free.perHour = 0;
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "free", "rotate", [MB], 10000).ok, true, "0 = unlimited");
});
(0, node_test_1.default)("pdf tools: Edit Text is Free by default; the admin switch makes it Pro-only (BUG-1601)", () => {
    const d = (0, pdfTools_1.defaultPdfToolSettings)();
    strict_1.default.equal(d.features.editTextProOnly, false);
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(d, "free", "pdf-editor", [MB], 0, "edit-text").ok, true, "Free may edit text by default");
    const s = (0, pdfTools_1.normalizePdfToolSettings)({ tools: {}, features: { editTextProOnly: true } });
    strict_1.default.equal(s.features.editTextProOnly, true);
    const free = (0, pdfTools_1.checkPdfTask)(s, "free", "pdf-editor", [MB], 0, "edit-text");
    strict_1.default.equal(!free.ok && free.reason, "pro_feature");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "free", "pdf-editor", [MB], 0).ok, true, "adding items stays Free");
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "pro", "pdf-editor", [MB], 0, "edit-text").ok, true);
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(s, "admin", "pdf-editor", [MB], 0, "edit-text").ok, true);
    // still under the normal hourly limit
    const h = (0, pdfTools_1.checkPdfTask)(d, "free", "pdf-editor", [MB], d.tools["pdf-editor"].free.perHour, "edit-text");
    strict_1.default.equal(!h.ok && h.reason, "hourly");
    strict_1.default.equal((0, pdfTools_1.normalizePdfToolSettings)({ features: { editTextProOnly: "yes" } }).features.editTextProOnly, false, "bad value -> default");
});
(0, node_test_1.default)("BUG-1753: Pro takes at most 20 files per task; Free limits unchanged", () => {
    const d = (0, pdfTools_1.defaultPdfToolSettings)();
    for (const id of ["merge", "jpg-to-pdf", "scan", "rotate", "page-numbers", "watermark"])
        strict_1.default.equal(d.tools[id].pro.maxFiles, 20, id);
    strict_1.default.equal(d.tools.compare.pro.maxFiles, 2);
    strict_1.default.equal(d.tools.merge.free.maxFiles, 10);
    strict_1.default.equal(d.tools["jpg-to-pdf"].free.maxFiles, 20);
    strict_1.default.equal(d.tools.rotate.free.maxFiles, 1);
    // an old stored value over the cap is lowered; a lower admin value is kept
    const v = (0, pdfTools_1.normalizePdfToolSettings)({ tools: { merge: { enabled: true, free: { maxMb: 25, maxFiles: 10, perHour: 10 }, pro: { maxMb: 100, maxFiles: 50, perHour: 200 } }, rotate: { enabled: true, free: { maxMb: 25, maxFiles: 1, perHour: 10 }, pro: { maxMb: 100, maxFiles: 10, perHour: 200 } } } });
    strict_1.default.equal(v.tools.merge.pro.maxFiles, 20);
    strict_1.default.equal(v.tools.rotate.pro.maxFiles, 10);
    const MBs = Array.from({ length: 21 }, () => 1024);
    const r = (0, pdfTools_1.checkPdfTask)(v, "pro", "merge", MBs, 0);
    strict_1.default.equal(r.ok, false);
    strict_1.default.match(r.message, /up to 20 files per task/);
    strict_1.default.equal((0, pdfTools_1.checkPdfTask)(v, "pro", "merge", MBs.slice(0, 20), 0).ok, true);
});
