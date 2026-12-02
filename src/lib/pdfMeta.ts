import { PDFDocument } from "pdf-lib";

const BRAND = "CVotter";

/**
 * Chrome/Skia page.pdf() stamps Producer as "Skia/PDF …" and Creator as the
 * HeadlessChrome UA. Rewrite both to the product name and keep Title.
 */
export async function stampCvotterMeta(pdf: Buffer | Uint8Array): Promise<Buffer> {
  const doc = await PDFDocument.load(pdf, { updateMetadata: false });
  const title = doc.getTitle();
  doc.setProducer(BRAND);
  doc.setCreator(BRAND);
  if (title) doc.setTitle(title);
  return Buffer.from(await doc.save({ updateFieldAppearances: false }));
}
