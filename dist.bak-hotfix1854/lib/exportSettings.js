"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_EXPORT_SETTINGS = exports.exportSettingsSchema = void 0;
exports.normalizeExportSettings = normalizeExportSettings;
exports.getExportSettings = getExportSettings;
exports.saveExportSettings = saveExportSettings;
exports.exportPlanOf = exportPlanOf;
exports.exportLimitFor = exportLimitFor;
exports.startOfUtcMonth = startOfUtcMonth;
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
/** Admin-controlled PDF export settings (AppSetting key "export"). */
exports.exportSettingsSchema = zod_1.z.object({
    /** Used when a resume has no page size of its own. */
    defaultPageSize: zod_1.z.enum(["A4", "US Letter"]),
    /** Extra outer PDF margin in millimetres (0 = the resume's own margins only). */
    marginMm: zod_1.z.number().int().min(0).max(30),
    /** "Made with CVotter" footer on PDFs of free (non-admin) accounts. */
    watermarkFree: zod_1.z.boolean(),
    watermarkText: zod_1.z.string().trim().min(1).max(80),
    /** PDF exports per calendar month (UTC); 0 = unlimited. */
    maxExports: zod_1.z.object({
        free: zod_1.z.number().int().min(0).max(100000),
        pro: zod_1.z.number().int().min(0).max(100000),
    }),
});
exports.DEFAULT_EXPORT_SETTINGS = {
    defaultPageSize: "A4",
    marginMm: 0,
    watermarkFree: false,
    watermarkText: "Made with CVotter",
    maxExports: { free: 0, pro: 0 },
};
const KEY = "export";
let cache = null;
const TTL_MS = 30_000;
/** Merges a stored value over the defaults; anything invalid falls back to the default. */
function normalizeExportSettings(raw) {
    const base = { ...exports.DEFAULT_EXPORT_SETTINGS, maxExports: { ...exports.DEFAULT_EXPORT_SETTINGS.maxExports } };
    if (!raw || typeof raw !== "object")
        return base;
    const obj = raw;
    const merged = {
        ...base,
        ...obj,
        maxExports: { ...base.maxExports, ...(obj.maxExports || {}) },
    };
    const parsed = exports.exportSettingsSchema.safeParse(merged);
    return parsed.success ? parsed.data : base;
}
async function getExportSettings() {
    if (cache && Date.now() - cache.at < TTL_MS)
        return cache.value;
    let value = exports.DEFAULT_EXPORT_SETTINGS;
    try {
        const row = await prisma_1.prisma.appSetting.findUnique({ where: { key: KEY } });
        value = normalizeExportSettings(row?.value);
    }
    catch {
        // Table missing before the migration is applied: defaults keep exports working.
    }
    cache = { at: Date.now(), value };
    return value;
}
async function saveExportSettings(value) {
    const clean = exports.exportSettingsSchema.parse(value);
    await prisma_1.prisma.appSetting.upsert({
        where: { key: KEY },
        create: { key: KEY, value: clean },
        update: { value: clean },
    });
    cache = { at: Date.now(), value: clean };
    return clean;
}
/**
 * Plan of an account for export limits. Admins are unlimited. A "pro" role or the billing plan
 * PRO (set in the admin console) uses the Pro limit; everyone else the Free limit.
 */
function exportPlanOf(role, billingPlan) {
    if (role === "admin")
        return "admin";
    if (role === "pro" || billingPlan === "PRO")
        return "pro";
    return "free";
}
function exportLimitFor(settings, role, billingPlan) {
    const plan = exportPlanOf(role, billingPlan);
    if (plan === "admin")
        return 0;
    return settings.maxExports[plan];
}
function startOfUtcMonth(now = new Date()) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), 1));
}
