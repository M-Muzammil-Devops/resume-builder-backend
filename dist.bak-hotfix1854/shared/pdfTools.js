"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PRO_MAX_FILES = exports.PDF_LIMIT_BOUNDS = exports.PDF_TOOL_FEATURES = exports.BATCH_TOOLS = exports.PDF_TOOL_IDS = exports.PDF_TOOL_DEFS = void 0;
exports.defaultPdfToolSettings = defaultPdfToolSettings;
exports.normalizePdfToolSettings = normalizePdfToolSettings;
exports.checkPdfTask = checkPdfTask;
exports.PDF_TOOL_DEFS = [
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
exports.PDF_TOOL_IDS = new Set(exports.PDF_TOOL_DEFS.map((t) => t.id));
/** Tools whose "multi" means a batch of separate PDFs processed with the same settings (BUG-1685). */
exports.BATCH_TOOLS = new Set(["rotate", "page-numbers", "watermark"]);
exports.PDF_TOOL_FEATURES = ["edit-text"];
exports.PDF_LIMIT_BOUNDS = { maxMb: [1, 500], maxFiles: [1, 500], perHour: [0, 10000] };
/** BUG-1753 (owner): Pro takes at most 20 files per task in every multi-file tool (Merge, JPG to PDF, batch ...). */
exports.PRO_MAX_FILES = 20;
function defaultFor(t) {
    // Browser tools cost us no server CPU, so Free is generous (iLovePDF Basic style: smaller files, fewer per task).
    if (t.kind === "server") {
        return { enabled: true, free: { maxMb: 10, maxFiles: 1, perHour: 3 }, pro: { maxMb: 50, maxFiles: t.multi ? 5 : 1, perHour: 30 } };
    }
    // BUG-1685: batch (same settings for several PDFs) is a Pro feature by default for these tools
    const batchOnly = exports.BATCH_TOOLS.has(t.id);
    const freeFiles = t.id === "compare" ? 2 : t.id === "jpg-to-pdf" || t.id === "scan" ? 20 : t.id === "merge" ? 10 : batchOnly ? 1 : t.multi ? 5 : 1;
    const proFiles = t.id === "compare" ? 2 : t.multi ? exports.PRO_MAX_FILES : 1;
    return { enabled: true, free: { maxMb: 25, maxFiles: freeFiles, perHour: 10 }, pro: { maxMb: 100, maxFiles: proFiles, perHour: 200 } };
}
function defaultPdfToolSettings() {
    return { tools: Object.fromEntries(exports.PDF_TOOL_DEFS.map((t) => [t.id, defaultFor(t)])), features: { editTextProOnly: false } };
}
function clampInt(v, [min, max], fallback) {
    return typeof v === "number" && Number.isInteger(v) && v >= min && v <= max ? v : fallback;
}
function normLimit(raw, d, multi, filesCap = Infinity) {
    const o = raw && typeof raw === "object" ? raw : {};
    return {
        maxMb: clampInt(o.maxMb, exports.PDF_LIMIT_BOUNDS.maxMb, d.maxMb),
        // BUG-1753: a stored Pro value over the cap (e.g. an old 50 for Merge) is lowered to the cap
        maxFiles: multi ? Math.min(filesCap, clampInt(o.maxFiles, exports.PDF_LIMIT_BOUNDS.maxFiles, d.maxFiles)) : 1,
        perHour: clampInt(o.perHour, exports.PDF_LIMIT_BOUNDS.perHour, d.perHour),
    };
}
/** Stored value over the defaults; any bad field falls back on its own. Unknown tools are dropped. */
function normalizePdfToolSettings(raw) {
    const d = defaultPdfToolSettings();
    const o = raw && typeof raw === "object" ? raw : {};
    const tools = o.tools && typeof o.tools === "object" ? o.tools : {};
    const f = o.features && typeof o.features === "object" ? o.features : {};
    const out = { tools: {}, features: { editTextProOnly: typeof f.editTextProOnly === "boolean" ? f.editTextProOnly : d.features.editTextProOnly } };
    for (const t of exports.PDF_TOOL_DEFS) {
        const def = d.tools[t.id];
        const r = tools[t.id] && typeof tools[t.id] === "object" ? tools[t.id] : {};
        out.tools[t.id] = {
            enabled: typeof r.enabled === "boolean" ? r.enabled : def.enabled,
            free: normLimit(r.free, def.free, t.multi),
            pro: normLimit(r.pro, def.pro, t.multi, exports.PRO_MAX_FILES),
        };
    }
    return out;
}
/** Pure check used by POST /pdf-tools/usage (admins have no caps). */
function checkPdfTask(settings, plan, tool, sizes, usedThisHour, feature) {
    const def = exports.PDF_TOOL_DEFS.find((t) => t.id === tool);
    if (!def)
        return { ok: false, reason: "unknown", message: "Unknown PDF tool." };
    if (!def.live)
        return { ok: false, reason: "not_live", message: `${def.title} is coming soon.` };
    const st = settings.tools[tool];
    if (!st?.enabled)
        return { ok: false, reason: "disabled", message: `${def.title} is turned off right now.` };
    if (plan === "admin")
        return { ok: true };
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
