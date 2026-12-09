/**
 * PDF Tools catalog (24 tools) and the Free / Pro limit defaults. The frontend keeps the same ids in
 * src/components/nav/tools.ts. `live` = usable now; the rest show "Coming soon" until their batch ships.
 * `kind`: "browser" tools run fully in the user's browser (pdf-lib / pdf.js, no file upload);
 * "server" tools will need host packages (qpdf, LibreOffice) and are not live yet.
 */
export type PdfToolKind = "browser" | "server";
export type PdfToolDef = { id: string; title: string; kind: PdfToolKind; multi: boolean; live: boolean };

export const PDF_TOOL_DEFS: PdfToolDef[] = [
  { id: "merge", title: "Merge PDF", kind: "browser", multi: true, live: true },
  { id: "split", title: "Split PDF", kind: "browser", multi: false, live: true },
  { id: "remove-pages", title: "Remove pages", kind: "browser", multi: false, live: true },
  { id: "extract-pages", title: "Extract pages", kind: "browser", multi: false, live: true },
  { id: "organize", title: "Organize PDF", kind: "browser", multi: false, live: true },
  { id: "scan", title: "Scan to PDF", kind: "browser", multi: true, live: true },
  { id: "repair", title: "Repair PDF", kind: "server", multi: false, live: true },
  { id: "jpg-to-pdf", title: "JPG to PDF", kind: "browser", multi: true, live: true },
  { id: "word-to-pdf", title: "Word to PDF", kind: "server", multi: false, live: true },
  { id: "excel-to-pdf", title: "Excel to PDF", kind: "server", multi: false, live: true },
  { id: "pdf-to-jpg", title: "PDF to JPG", kind: "browser", multi: false, live: true },
  { id: "pdf-to-word", title: "PDF to Word", kind: "browser", multi: false, live: true },
  { id: "pdf-to-powerpoint", title: "PDF to PowerPoint", kind: "browser", multi: false, live: true },
  { id: "pdf-to-excel", title: "PDF to Excel", kind: "browser", multi: false, live: true },
  { id: "rotate", title: "Rotate PDF", kind: "browser", multi: true, live: true },
  { id: "page-numbers", title: "Add page numbers", kind: "browser", multi: true, live: true },
  { id: "watermark", title: "Add watermark", kind: "browser", multi: true, live: true },
  { id: "crop", title: "Crop PDF", kind: "browser", multi: false, live: true },
  { id: "pdf-editor", title: "Edit PDF", kind: "browser", multi: false, live: true },
  { id: "forms", title: "PDF Forms", kind: "browser", multi: false, live: true },
  { id: "unlock", title: "Unlock PDF", kind: "server", multi: false, live: true },
  { id: "protect", title: "Protect PDF", kind: "server", multi: false, live: true },
  { id: "sign", title: "Sign PDF", kind: "browser", multi: false, live: true },
  { id: "compare", title: "Compare PDF", kind: "browser", multi: true, live: true },
];

export const PDF_TOOL_IDS = new Set(PDF_TOOL_DEFS.map((t) => t.id));

/** Tools whose "multi" means a batch of separate PDFs processed with the same settings (BUG-1685). */
export const BATCH_TOOLS = new Set(["rotate", "page-numbers", "watermark"]);

/** Per plan: max MB per file, max files per task (multi tools only), tasks per hour (0 = unlimited). */
export type PdfPlanLimit = { maxMb: number; maxFiles: number; perHour: number };
export type PdfToolSetting = { enabled: boolean; free: PdfPlanLimit; pro: PdfPlanLimit };
/**
 * Feature switches inside a tool. `editTextProOnly`: Edit PDF > Edit Text (change existing text) for
 * Pro only. Default false: Free users get it under the normal Edit PDF limits (BUG-1601).
 */
export type PdfToolFeatures = { editTextProOnly: boolean };
export type PdfToolSettings = { tools: Record<string, PdfToolSetting>; features: PdfToolFeatures };
export const PDF_TOOL_FEATURES = ["edit-text"] as const;
export type PdfToolFeature = (typeof PDF_TOOL_FEATURES)[number];

export const PDF_LIMIT_BOUNDS = { maxMb: [1, 500], maxFiles: [1, 500], perHour: [0, 10000] } as const;
/** BUG-1753 (owner): Pro takes at most 20 files per task in every multi-file tool (Merge, JPG to PDF, batch ...). */
export const PRO_MAX_FILES = 20;

function defaultFor(t: PdfToolDef): PdfToolSetting {
  // Browser tools cost us no server CPU, so Free is generous (iLovePDF Basic style: smaller files, fewer per task).
  if (t.kind === "server") {
    return { enabled: true, free: { maxMb: 10, maxFiles: 1, perHour: 3 }, pro: { maxMb: 50, maxFiles: t.multi ? 5 : 1, perHour: 30 } };
  }
  // BUG-1685: batch (same settings for several PDFs) is a Pro feature by default for these tools
  const batchOnly = BATCH_TOOLS.has(t.id);
  const freeFiles = t.id === "compare" ? 2 : t.id === "jpg-to-pdf" || t.id === "scan" ? 20 : t.id === "merge" ? 10 : batchOnly ? 1 : t.multi ? 5 : 1;
  const proFiles = t.id === "compare" ? 2 : t.multi ? PRO_MAX_FILES : 1;
  return { enabled: true, free: { maxMb: 25, maxFiles: freeFiles, perHour: 10 }, pro: { maxMb: 100, maxFiles: proFiles, perHour: 200 } };
}

export function defaultPdfToolSettings(): PdfToolSettings {
  return { tools: Object.fromEntries(PDF_TOOL_DEFS.map((t) => [t.id, defaultFor(t)])), features: { editTextProOnly: false } };
}

function clampInt(v: unknown, [min, max]: readonly [number, number], fallback: number): number {
  return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}

function normLimit(raw: unknown, d: PdfPlanLimit, multi: boolean, filesCap = Infinity): PdfPlanLimit {
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  return {
    maxMb: clampInt(o.maxMb, PDF_LIMIT_BOUNDS.maxMb, d.maxMb),
    // BUG-1753: a stored Pro value over the cap (e.g. an old 50 for Merge) is lowered to the cap
    maxFiles: multi ? Math.min(filesCap, clampInt(o.maxFiles, PDF_LIMIT_BOUNDS.maxFiles, d.maxFiles)) : 1,
    perHour: clampInt(o.perHour, PDF_LIMIT_BOUNDS.perHour, d.perHour),
  };
}

/** Stored value over the defaults; any bad field falls back on its own. Unknown tools are dropped. */
export function normalizePdfToolSettings(raw: unknown): PdfToolSettings {
  const d = defaultPdfToolSettings();
  const o = raw && typeof raw === "object" ? (raw as Record<string, unknown>) : {};
  const tools = o.tools && typeof o.tools === "object" ? (o.tools as Record<string, unknown>) : {};
  const f = o.features && typeof o.features === "object" ? (o.features as Record<string, unknown>) : {};
  const out: PdfToolSettings = { tools: {}, features: { editTextProOnly: typeof f.editTextProOnly === "boolean" ? f.editTextProOnly : d.features.editTextProOnly } };
  for (const t of PDF_TOOL_DEFS) {
    const def = d.tools[t.id];
    const r = tools[t.id] && typeof tools[t.id] === "object" ? (tools[t.id] as Record<string, unknown>) : {};
    out.tools[t.id] = {
      enabled: typeof r.enabled === "boolean" ? r.enabled : def.enabled,
      free: normLimit(r.free, def.free, t.multi),
      pro: normLimit(r.pro, def.pro, t.multi, PRO_MAX_FILES),
    };
  }
  return out;
}

export type PdfPlan = "free" | "pro" | "admin";
export type PdfLimitCheck =
  | { ok: true }
  | { ok: false; reason: "unknown" | "disabled" | "not_live" | "files" | "file_size" | "hourly" | "daily" | "pro_feature"; message: string; limit?: number };

/** Pure check used by POST /pdf-tools/usage (admins have no caps). */
export function checkPdfTask(
  settings: PdfToolSettings,
  plan: PdfPlan,
  tool: string,
  sizes: number[],
  usedThisHour: number,
  feature?: PdfToolFeature
): PdfLimitCheck {
  const def = PDF_TOOL_DEFS.find((t) => t.id === tool);
  if (!def) return { ok: false, reason: "unknown", message: "Unknown PDF tool." };
  if (!def.live) return { ok: false, reason: "not_live", message: `${def.title} is coming soon.` };
  const st = settings.tools[tool];
  if (!st?.enabled) return { ok: false, reason: "disabled", message: `${def.title} is turned off right now.` };
  if (plan === "admin") return { ok: true };
  if (feature === "edit-text" && tool === "pdf-editor" && plan === "free" && settings.features?.editTextProOnly) {
    return { ok: false, reason: "pro_feature", message: "Edit Text (changing the existing text of a PDF) is part of Pro." };
  }
  const lim = plan === "pro" ? st.pro : st.free;
  const maxFiles = def.multi ? lim.maxFiles : 1;
  if (sizes.length > maxFiles) {
    return { ok: false, reason: "files", limit: maxFiles, message: `Your plan allows up to ${maxFiles} file${maxFiles === 1 ? "" : "s"} per task for ${def.title}.` };
  }
  const maxBytes = lim.maxMb * 1024 * 1024;
  if (sizes.some((b) => b > maxBytes)) {
    return { ok: false, reason: "file_size", limit: lim.maxMb, message: `Your plan allows files up to ${lim.maxMb} MB for ${def.title}.` };
  }
  if (lim.perHour > 0 && usedThisHour >= lim.perHour) {
    return { ok: false, reason: "hourly", limit: lim.perHour, message: `You've used ${def.title} ${lim.perHour} time${lim.perHour === 1 ? "" : "s"} this hour, the limit on your plan.` };
  }
  return { ok: true };
}
