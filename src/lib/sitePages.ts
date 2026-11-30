import { PDF_TOOL_DEFS } from "../shared/pdfTools";

/** Public website pages (frontend sitemap.ts + the PDF tool pages in components/nav/tools.ts). */
export const SITE_PAGES = [
  "/",
  "/tools",
  "/tools/audio-noise-remover",
  "/login",
  "/register",
  "/forgot-password",
  "/privacy",
  "/terms",
  "/contact",
] as const;

/** Every tool page, from the catalog (was a stale hand-written list with removed tools). */
export const PDF_TOOL_SLUGS: string[] = PDF_TOOL_DEFS.filter((t) => t.live).map((t) => t.id);

export const ALL_SITE_PAGES: string[] = [...SITE_PAGES, ...PDF_TOOL_SLUGS.map((s) => `/tools/pdf/${s}`)];
