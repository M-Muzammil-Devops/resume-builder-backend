"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ALL_SITE_PAGES = exports.PDF_TOOL_SLUGS = exports.SITE_PAGES = void 0;
const pdfTools_1 = require("../shared/pdfTools");
/** Public website pages (frontend sitemap.ts + the PDF tool pages in components/nav/tools.ts). */
exports.SITE_PAGES = [
    "/",
    "/tools",
    "/tools/audio-noise-remover",
    "/login",
    "/register",
    "/forgot-password",
    "/privacy",
    "/terms",
    "/contact",
];
/** Every tool page, from the catalog (was a stale hand-written list with removed tools). */
exports.PDF_TOOL_SLUGS = pdfTools_1.PDF_TOOL_DEFS.filter((t) => t.live).map((t) => t.id);
exports.ALL_SITE_PAGES = [...exports.SITE_PAGES, ...exports.PDF_TOOL_SLUGS.map((s) => `/tools/pdf/${s}`)];
