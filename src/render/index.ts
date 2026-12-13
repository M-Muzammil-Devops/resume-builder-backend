/**
 * Slim backend (Phase 2): where a PDF is drawn. Today (no env set) every render launches a local
 * Chrome and closes it afterwards, exactly as before.
 */
import { launchBrowser } from "./browser";
import { renderHtmlPdf } from "./htmlPdf";
import { renderResumePdf, type PageSize, type RenderLog, type ResumeRenderJob } from "./resumePdf";

export type { PageSize, RenderLog, ResumeRenderJob } from "./resumePdf";

async function withLocalBrowser<T>(fn: (browser: Awaited<ReturnType<typeof launchBrowser>>) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

/** Resume PDF bytes (unstamped). */
export async function renderResume(job: ResumeRenderJob, log: RenderLog): Promise<Uint8Array> {
  return withLocalBrowser((browser) => renderResumePdf(browser, job, log));
}

/** Letter PDF bytes (unstamped) from self-contained HTML. */
export async function renderHtml(html: string, pageSize: PageSize = "A4"): Promise<Uint8Array> {
  return withLocalBrowser((browser) => renderHtmlPdf(browser, html, pageSize));
}
