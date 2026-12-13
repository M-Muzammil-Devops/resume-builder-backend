import { renderHtml } from "../render";
import { stampCvotterMeta } from "./pdfMeta";

/**
 * Batch 2: business-letter PDF from self-contained HTML (no scripts, no network).
 * Uses the same Chrome as the resume PDF export (local, or the renderer service when RENDERER_URL is set).
 */
export async function pdfFromHtml(html: string, pageSize: "A4" | "US Letter" = "A4"): Promise<Buffer> {
  const pdf = await renderHtml(html, pageSize);
  return stampCvotterMeta(pdf);
}
