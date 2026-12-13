/**
 * Slim backend (Phase 2): where a PDF is drawn.
 * - RENDERER_URL unset (today): every render launches a local Chrome and closes it afterwards.
 * - RENDERER_URL set: the renderer service draws it (one shared Chrome, 2 jobs at a time).
 *   A misconfigured or unreachable service fails the export; it never silently falls back.
 */
import { PrintRenderError } from "../lib/exportFormats";
import { ServiceError, callService, rendererService, type RemoteService } from "../lib/serviceClient";
import { launchBrowser } from "./browser";
import { renderHtmlPdf } from "./htmlPdf";
import { renderResumePdf, type PageSize, type RenderLog, type ResumeRenderJob } from "./resumePdf";

export type { PageSize, RenderLog, ResumeRenderJob } from "./resumePdf";

/** Largest PDF accepted from the renderer service. */
const RENDER_MAX_BYTES = (Number(process.env.RENDERER_MAX_PDF_MB) || 50) * 1024 * 1024;

async function withLocalBrowser<T>(fn: (browser: Awaited<ReturnType<typeof launchBrowser>>) => Promise<T>): Promise<T> {
  const browser = await launchBrowser();
  try {
    return await fn(browser);
  } finally {
    await browser.close();
  }
}

/** Turns a service failure into the errors the export routes already know (exportErrorBody). */
function renderError(err: unknown): Error {
  if (!(err instanceof ServiceError)) return err instanceof Error ? err : new Error(String(err));
  if (err.code === "PRINT_RENDER") return new PrintRenderError(err.message, err.pageLog ?? []);
  if (err.code === "RENDERER_UNAVAILABLE" || err.code === "SERVICE_UNAVAILABLE" || err.code === "SERVICE_MISCONFIGURED") {
    // "Failed to launch" = the public "renderer is not available" message.
    return new Error("Failed to launch the PDF renderer service (" + err.code + ").");
  }
  return new Error("PDF renderer service error (" + err.code + ").");
}

async function remotePdf(service: RemoteService, path: string, payload: unknown): Promise<Uint8Array> {
  let pdf: Buffer;
  try {
    pdf = await callService({ service, path, body: JSON.stringify(payload), contentType: "application/json", maxBytes: RENDER_MAX_BYTES });
  } catch (err) {
    throw renderError(err);
  }
  if (pdf.subarray(0, 5).toString("latin1") !== "%PDF-") throw new Error("PDF renderer service error (NOT_PDF).");
  return pdf;
}

/** Resume PDF bytes (unstamped). */
export async function renderResume(job: ResumeRenderJob, log: RenderLog): Promise<Uint8Array> {
  const remote = rendererService();
  if (remote) return remotePdf(remote, "/v1/render/resume", job);
  return withLocalBrowser((browser) => renderResumePdf(browser, job, log));
}

/** Letter PDF bytes (unstamped) from self-contained HTML. */
export async function renderHtml(html: string, pageSize: PageSize = "A4"): Promise<Uint8Array> {
  const remote = rendererService();
  if (remote) return remotePdf(remote, "/v1/render/html", { html, pageSize });
  return withLocalBrowser((browser) => renderHtmlPdf(browser, html, pageSize));
}
