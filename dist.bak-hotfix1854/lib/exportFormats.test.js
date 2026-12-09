"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const exportFormats_1 = require("./exportFormats");
(0, node_test_1.default)("BUG-705 export format parsing defaults to pdf and rejects unknown formats", () => {
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)(undefined), "pdf");
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)(""), "pdf");
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)("PDF"), "pdf");
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)("docx"), "docx");
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)("txt"), "txt");
    strict_1.default.equal((0, exportFormats_1.parseExportFormat)("exe"), null);
});
(0, node_test_1.default)("BUG-705 DOCX export is a real OOXML zip with the DOCX MIME type", async () => {
    const buf = await (0, exportFormats_1.docxFromText)("JANE DOE\nEngineer\nhttps://example.com/in/jane", { pageSize: "A4" });
    strict_1.default.ok(buf.length > 1000);
    strict_1.default.equal(buf.subarray(0, 2).toString("latin1"), "PK");
    strict_1.default.equal(exportFormats_1.EXPORT_MIME.docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
    strict_1.default.match(exportFormats_1.EXPORT_MIME.txt, /^text\/plain/);
    strict_1.default.equal(exportFormats_1.EXPORT_MIME.pdf, "application/pdf");
});
(0, node_test_1.default)("BUG-705 export errors are explicit and never leak paths or stacks", () => {
    const body = (0, exportFormats_1.exportErrorBody)(new exportFormats_1.PrintRenderError("The print view did not finish loading in time.", ["[error] x"]));
    strict_1.default.equal(body.message, "The print view did not finish loading in time.");
    const generic = (0, exportFormats_1.exportErrorBody)(new Error("ENOENT: C:\\Users\\me\\secret.ttf at foo (D:\\x.ts:1:1)"));
    strict_1.default.equal(/[A-Z]:\\|ENOENT|\.ts:/.test(JSON.stringify(generic)), false);
    strict_1.default.equal(/Waiting for selector/.test(JSON.stringify(generic)), false);
});
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const samplePhotos_1 = require("./samplePhotos");
const resumeSchema_1 = require("./resumeSchema");
const exportFormats_2 = require("./exportFormats");
const export_1 = require("../routes/export");
(0, node_test_1.default)("BUG-1300 sample photo allowlist matches the files in frontend public/templates/photos", () => {
    const dir = node_path_1.default.resolve(process.cwd(), "..", "resume-builder-frontend", "public", "templates", "photos");
    const onDisk = (0, node_fs_1.readdirSync)(dir).filter((f) => f.endsWith(".webp")).map((f) => f.replace(/\.webp$/, "")).sort();
    strict_1.default.deepEqual([...samplePhotos_1.SAMPLE_PHOTO_IDS].sort(), onDisk);
});
(0, node_test_1.default)("BUG-1300 only real sample photo ids are accepted as photoUrl", () => {
    for (const id of samplePhotos_1.SAMPLE_PHOTO_IDS)
        strict_1.default.equal((0, resumeSchema_1.safePhotoUrl)(`/templates/photos/${id}.webp`), `/templates/photos/${id}.webp`);
    strict_1.default.equal((0, samplePhotos_1.isKnownSamplePhoto)("/templates/photos/nope-nothing.webp"), false);
    strict_1.default.equal((0, resumeSchema_1.safePhotoUrl)("/templates/photos/nope-nothing.webp"), "");
    const bad = { sections: [{ type: "header", photoUrl: "/templates/photos/nope-nothing.webp" }] };
    strict_1.default.ok((0, resumeSchema_1.photoUrlError)(bad));
    strict_1.default.equal((0, resumeSchema_1.photoUrlError)({ sections: [{ type: "header", photoUrl: "/templates/photos/steady-form.webp" }] }), null);
});
(0, node_test_1.default)("BUG-1301 design pageSize and background are strict enums", () => {
    for (const v of ["Legal", "A3", "x"])
        strict_1.default.ok((0, resumeSchema_1.designError)({ pageSize: v }), `pageSize ${v}`);
    for (const v of ["A4", "a4", "US Letter", "Letter", "letter"])
        strict_1.default.equal((0, resumeSchema_1.designError)({ pageSize: v }), null, v);
    strict_1.default.ok((0, resumeSchema_1.designError)({ background: "purple" }));
    for (const v of ["white", "soft-gray", "mint", "warm"])
        strict_1.default.equal((0, resumeSchema_1.designError)({ background: v }), null, v);
    strict_1.default.ok((0, resumeSchema_1.designError)({ columnLayout: "triple" }));
    strict_1.default.ok((0, resumeSchema_1.designError)({ listColumns: 5 }));
    strict_1.default.ok((0, resumeSchema_1.designError)({ accentColor: "red" }));
});
(0, node_test_1.default)("BUG-1296 DOCX embeds the header photo (webp sample converted to PNG)", async () => {
    const photo = await (0, exportFormats_2.loadDocxPhoto)("/templates/photos/steady-form.webp", 96, 96);
    strict_1.default.ok(photo && photo.data.subarray(1, 4).toString("latin1") === "PNG");
    const withPhoto = await (0, exportFormats_1.docxFromText)("JANE DOE", { pageSize: "A4", photo });
    const without = await (0, exportFormats_1.docxFromText)("JANE DOE", { pageSize: "A4" });
    strict_1.default.ok(withPhoto.length > without.length + 1000);
    strict_1.default.ok(withPhoto.includes(Buffer.from("word/media/")));
    strict_1.default.equal(await (0, exportFormats_2.loadDocxPhoto)("/templates/photos/nope-nothing.webp", 96, 96), null);
    const html = `<div class="rb-photo-slot" style="width:96px;height:96px;border-radius:50%;overflow:hidden">
        <img src="/templates/photos/steady-form.webp" alt="" style="width:100%"/></div>`;
    strict_1.default.ok(await (0, export_1.docxPhotoFromHtml)(html));
    strict_1.default.equal(await (0, export_1.docxPhotoFromHtml)("<div class=\"rb-photo-slot rb-mono\"></div>"), null);
});
