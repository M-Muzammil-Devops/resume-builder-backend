import assert from "node:assert/strict";
import test from "node:test";
import { EXPORT_MIME, PrintRenderError, docxFromText, exportErrorBody, parseExportFormat } from "./exportFormats";

test("BUG-705 export format parsing defaults to pdf and rejects unknown formats", () => {
  assert.equal(parseExportFormat(undefined), "pdf");
  assert.equal(parseExportFormat(""), "pdf");
  assert.equal(parseExportFormat("PDF"), "pdf");
  assert.equal(parseExportFormat("docx"), "docx");
  assert.equal(parseExportFormat("txt"), "txt");
  assert.equal(parseExportFormat("exe"), null);
});

test("BUG-705 DOCX export is a real OOXML zip with the DOCX MIME type", async () => {
  const buf = await docxFromText("JANE DOE\nEngineer\nhttps://example.com/in/jane", { pageSize: "A4" });
  assert.ok(buf.length > 1000);
  assert.equal(buf.subarray(0, 2).toString("latin1"), "PK");
  assert.equal(EXPORT_MIME.docx, "application/vnd.openxmlformats-officedocument.wordprocessingml.document");
  assert.match(EXPORT_MIME.txt, /^text\/plain/);
  assert.equal(EXPORT_MIME.pdf, "application/pdf");
});

test("BUG-705 export errors are explicit and never leak paths or stacks", () => {
  const body = exportErrorBody(new PrintRenderError("The print view did not finish loading in time.", ["[error] x"]));
  assert.equal(body.message, "The print view did not finish loading in time.");
  const generic = exportErrorBody(new Error("ENOENT: C:\\Users\\me\\secret.ttf at foo (D:\\x.ts:1:1)"));
  assert.equal(/[A-Z]:\\|ENOENT|\.ts:/.test(JSON.stringify(generic)), false);
  assert.equal(/Waiting for selector/.test(JSON.stringify(generic)), false);
});

import { readdirSync } from "node:fs";
import path from "node:path";
import { SAMPLE_PHOTO_IDS, isKnownSamplePhoto } from "./samplePhotos";
import { designError, photoUrlError, safePhotoUrl } from "./resumeSchema";
import { loadDocxPhoto } from "./exportFormats";
import { docxPhotoFromHtml } from "../routes/export";

test("BUG-1300 sample photo allowlist matches the files in frontend public/templates/photos", () => {
  const dir = path.resolve(process.cwd(), "..", "resume-builder-frontend", "public", "templates", "photos");
  const onDisk = readdirSync(dir).filter((f) => f.endsWith(".webp")).map((f) => f.replace(/\.webp$/, "")).sort();
  assert.deepEqual([...SAMPLE_PHOTO_IDS].sort(), onDisk);
});

test("BUG-1300 only real sample photo ids are accepted as photoUrl", () => {
  for (const id of SAMPLE_PHOTO_IDS) assert.equal(safePhotoUrl(`/templates/photos/${id}.webp`), `/templates/photos/${id}.webp`);
  assert.equal(isKnownSamplePhoto("/templates/photos/nope-nothing.webp"), false);
  assert.equal(safePhotoUrl("/templates/photos/nope-nothing.webp"), "");
  const bad = { sections: [{ type: "header", photoUrl: "/templates/photos/nope-nothing.webp" }] };
  assert.ok(photoUrlError(bad));
  assert.equal(photoUrlError({ sections: [{ type: "header", photoUrl: "/templates/photos/steady-form.webp" }] }), null);
});

test("BUG-1301 design pageSize and background are strict enums", () => {
  for (const v of ["Legal", "A3", "x"]) assert.ok(designError({ pageSize: v }), `pageSize ${v}`);
  for (const v of ["A4", "a4", "US Letter", "Letter", "letter"]) assert.equal(designError({ pageSize: v }), null, v);
  assert.ok(designError({ background: "purple" }));
  for (const v of ["white", "soft-gray", "mint", "warm"]) assert.equal(designError({ background: v }), null, v);
  assert.ok(designError({ columnLayout: "triple" }));
  assert.ok(designError({ listColumns: 5 }));
  assert.ok(designError({ accentColor: "red" }));
});

test("BUG-1296 DOCX embeds the header photo (webp sample converted to PNG)", async () => {
  const photo = await loadDocxPhoto("/templates/photos/steady-form.webp", 96, 96);
  assert.ok(photo && photo.data.subarray(1, 4).toString("latin1") === "PNG");
  const withPhoto = await docxFromText("JANE DOE", { pageSize: "A4", photo });
  const without = await docxFromText("JANE DOE", { pageSize: "A4" });
  assert.ok(withPhoto.length > without.length + 1000);
  assert.ok(withPhoto.includes(Buffer.from("word/media/")));
  assert.equal(await loadDocxPhoto("/templates/photos/nope-nothing.webp", 96, 96), null);
  const html = `<div class="rb-photo-slot" style="width:96px;height:96px;border-radius:50%;overflow:hidden">
        <img src="/templates/photos/steady-form.webp" alt="" style="width:100%"/></div>`;
  assert.ok(await docxPhotoFromHtml(html));
  assert.equal(await docxPhotoFromHtml("<div class=\"rb-photo-slot rb-mono\"></div>"), null);
});


// ---- BUG-1884 / BUG-1885: DOCX name first, real headings, no leading spaces -------------------------------
import { inflateRawSync } from "node:zlib";
import { buildTemplateContent, buildTemplateDesign } from "../shared";
import { LANDING_PRESETS } from "../shared/templateStarter";
import { DOCX_NAME_MARK, DOCX_SECTION_MARK } from "./exportFormats";
import { docxTextOf, resumeToHtml } from "../routes/export";

/** Reads one file out of a DOCX (zip) using the central directory; no extra dependency. */
function zipText(buf: Buffer, name: string): string {
  const end = buf.lastIndexOf(Buffer.from([0x50, 0x4b, 0x05, 0x06]));
  const count = buf.readUInt16LE(end + 10);
  let p = buf.readUInt32LE(end + 16);
  for (let i = 0; i < count; i++) {
    const method = buf.readUInt16LE(p + 10);
    const csize = buf.readUInt32LE(p + 20);
    const nlen = buf.readUInt16LE(p + 28);
    const elen = buf.readUInt16LE(p + 30);
    const clen = buf.readUInt16LE(p + 32);
    const local = buf.readUInt32LE(p + 42);
    const entry = buf.subarray(p + 46, p + 46 + nlen).toString("utf8");
    if (entry === name) {
      const start = local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
      const data = buf.subarray(start, start + csize);
      return (method === 8 ? inflateRawSync(data) : data).toString("utf8");
    }
    p += 46 + nlen + elen + clen;
  }
  throw new Error("missing " + name);
}

async function docxParagraphs(buf: Buffer) {
  const doc = zipText(buf, "word/document.xml");
  const styles = zipText(buf, "word/styles.xml");
  const paras = [...doc.matchAll(/<w:p>([\s\S]*?)<\/w:p>|<w:p [^>]*>([\s\S]*?)<\/w:p>/g)].map((m) => {
    const body = m[1] ?? m[2] ?? "";
    return {
      style: /<w:pStyle w:val="([^"]+)"/.exec(body)?.[1] ?? null,
      text: [...body.matchAll(/<w:t[^>]*>([\s\S]*?)<\/w:t>/g)].map((t) => t[1]).join(""),
    };
  });
  return { doc, styles, paras };
}

test("BUG-1884 BUG-1885 DOCX starts with the candidate name, uses Heading 1/2 and has no leading spaces (all presets)", async () => {
  for (const id of Object.keys(LANDING_PRESETS)) {
    const content = buildTemplateContent(id);
    const design = buildTemplateDesign(id);
    const html = resumeToHtml(content, design, "QA-PARITY std", (LANDING_PRESETS as Record<string, { layoutKey: string }>)[id].layoutKey);
    const name = /<h1[^>]*>([\s\S]*?)<\/h1>/.exec(html)![1].replace(/<[^>]+>/g, "").trim();
    const { doc, styles, paras } = await docxParagraphs(await docxFromText(docxTextOf(html), { pageSize: "A4", fontFamily: design.fontFamily }));
    const withText = paras.filter((p) => p.text.trim());
    assert.equal(withText[0].text, name, id + ": first line is the candidate name");
    assert.equal(withText[0].style, "Heading1", id + ": the name is Heading 1");
    assert.ok(!paras.some((p) => p.text.includes("QA-PARITY std")), id + ": no internal resume title in the body");
    assert.ok(paras.filter((p) => p.style === "Heading2").length >= 3, id + ": section titles are Heading 2");
    assert.ok(!paras.some((p) => /^\s/.test(p.text)), id + ": no paragraph starts with whitespace");
    assert.ok(!doc.includes(DOCX_NAME_MARK) && !doc.includes(DOCX_SECTION_MARK), id + ": markers never reach the file");
    assert.match(styles, /w:styleId="Heading1"/);
    assert.match(styles, /w:styleId="Heading2"/);
  }
});

test("BUG-1885 section titles keep the look of the body text (Heading styles override font, size, colour, bold)", async () => {
  const html = resumeToHtml(buildTemplateContent("classic-serif"), buildTemplateDesign("classic-serif"), "T", "classic");
  const { styles } = await docxParagraphs(await docxFromText(docxTextOf(html), { pageSize: "A4", fontFamily: "Lato" }));
  const h2 = /<w:style [^>]*w:styleId="Heading2"[\s\S]*?<\/w:style>/.exec(styles)![0];
  assert.match(h2, /w:ascii="Lato"/);
  assert.match(h2, /<w:sz w:val="21"/);
  assert.match(h2, /<w:color w:val="000000"/);
  assert.doesNotMatch(h2, /<w:b\/>|<w:b w:val="(1|true)"/);
  assert.equal((styles.match(/w:styleId="Heading2"/g) || []).length, 1, "Heading2 is defined once");
});

test("BUG-1884 docxFromText without markers still trims indentation and writes empty spacer paragraphs", async () => {
  const { paras } = await docxParagraphs(await docxFromText("   Jane\n\n      Engineer\n  https://example.com/x", { pageSize: "A4" }));
  assert.deepEqual(paras.map((p) => p.text), ["Jane", "", "Engineer", "https://example.com/x"]);
  assert.ok(paras.every((p) => p.style === null));
});

test("BUG-1885 a resume that contains the marker characters cannot forge a heading", async () => {
  const html = "<html><head><title>T</title></head><body><h1>Jane</h1><p>" + DOCX_SECTION_MARK + "Fake heading</p><h2>Skills</h2><p>x</p></body></html>";
  const { paras } = await docxParagraphs(await docxFromText(docxTextOf(html), { pageSize: "A4" }));
  assert.deepEqual(paras.filter((p) => p.style).map((p) => [p.style, p.text]), [["Heading1", "Jane"], ["Heading2", "Skills"]]);
  assert.ok(paras.some((p) => p.text === "Fake heading" && p.style === null));
});
