import type { PageSize, PageTarget } from "./resumePdf";

/**
 * Batch 2: business-letter PDF from self-contained HTML (no scripts, no network).
 * Shared by the API (local fallback) and the renderer service. Not stamped here.
 */
export async function renderHtmlPdf(target: PageTarget, html: string, pageSize: PageSize = "A4"): Promise<Uint8Array> {
  const page = await target.newPage();
  await page.setJavaScriptEnabled(false);
  await page.setRequestInterception(true);
  // Only the inline document itself; nothing can be fetched.
  page.on("request", (req) => (req.url().startsWith("data:") || req.url() === "about:blank" ? req.continue() : req.abort()));
  await page.setContent(html, { waitUntil: "load", timeout: 20000 });
  return page.pdf({
    printBackground: true,
    preferCSSPageSize: true,
    width: pageSize === "US Letter" ? "8.5in" : "210mm",
    height: pageSize === "US Letter" ? "11in" : "297mm",
  });
}
