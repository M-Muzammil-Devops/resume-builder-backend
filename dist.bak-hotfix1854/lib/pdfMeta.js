"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.stampCvotterMeta = stampCvotterMeta;
const pdf_lib_1 = require("pdf-lib");
const BRAND = "CVotter";
/**
 * Chrome/Skia page.pdf() stamps Producer as "Skia/PDF …" and Creator as the
 * HeadlessChrome UA. Rewrite both to the product name and keep Title.
 */
async function stampCvotterMeta(pdf) {
    const doc = await pdf_lib_1.PDFDocument.load(pdf, { updateMetadata: false });
    const title = doc.getTitle();
    doc.setProducer(BRAND);
    doc.setCreator(BRAND);
    if (title)
        doc.setTitle(title);
    return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}
