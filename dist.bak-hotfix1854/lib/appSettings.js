"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_ADMIN_SETTINGS = exports.adminSettingsSchema = void 0;
exports.normalizeAdminSettings = normalizeAdminSettings;
exports.getAdminSettings = getAdminSettings;
exports.saveAdminSettings = saveAdminSettings;
exports.pdfSectionLimitFor = pdfSectionLimitFor;
exports.registrationOpen = registrationOpen;
exports.integrationStatus = integrationStatus;
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const env_1 = require("../config/env");
const mailer_1 = require("./mailer");
const exportSettings_1 = require("./exportSettings");
const sectionLimit_1 = require("../shared/sectionLimit");
/**
 * Admin Settings (AppSetting key "admin"). The free-plan PDF export limit and the free watermark are the
 * same live values as the PDF control settings (AppSetting key "export"), so there is one source of truth.
 */
exports.adminSettingsSchema = zod_1.z.object({
    siteName: zod_1.z.string().trim().min(1).max(60),
    supportEmail: zod_1.z.union([zod_1.z.literal(""), zod_1.z.string().trim().email().max(160)]),
    freeLimits: zod_1.z.object({
        /** PDF exports per month for Free accounts (0 = unlimited). Live: export settings. */
        pdfExportsPerMonth: zod_1.z.number().int().min(0).max(100000),
        /** Audio minutes per month for Free accounts (0 = unlimited). */
        audioMinutesPerMonth: zod_1.z.number().int().min(0).max(100000),
        /** Resumes a Free account can keep (0 = unlimited). */
        maxResumes: zod_1.z.number().int().min(0).max(1000),
        /** "Made with CVotter" footer on Free PDFs. Live: export settings. */
        watermark: zod_1.z.boolean(),
        /** Free plan: PDF download is blocked above this many sections (Header excluded; 0 = unlimited). */
        maxSectionsForFreePdf: zod_1.z.number().int().min(0).max(100),
        /** Free plan: section limit for PDF download on/off. */
        enforceFreeSectionLimit: zod_1.z.boolean(),
    }),
    registrationOpen: zod_1.z.boolean(),
    maintenance: zod_1.z.object({
        enabled: zod_1.z.boolean(),
        message: zod_1.z.string().trim().max(300),
    }),
});
exports.DEFAULT_ADMIN_SETTINGS = {
    siteName: "CVotter",
    supportEmail: "",
    freeLimits: {
        pdfExportsPerMonth: 5,
        audioMinutesPerMonth: 20,
        maxResumes: 5,
        watermark: true,
        maxSectionsForFreePdf: sectionLimit_1.DEFAULT_FREE_PDF_SECTION_LIMIT,
        enforceFreeSectionLimit: true,
    },
    registrationOpen: true,
    maintenance: { enabled: false, message: "We are doing a short update. Please check back in a few minutes." },
};
const KEY = "admin";
const TTL_MS = 30_000;
let cache = null;
/** Merges a stored value over the defaults; any invalid field falls back to its default. */
function normalizeAdminSettings(raw, live) {
    const d = exports.DEFAULT_ADMIN_SETTINGS;
    const o = raw && typeof raw === "object" ? raw : {};
    const fl = o.freeLimits && typeof o.freeLimits === "object" ? o.freeLimits : {};
    const mt = o.maintenance && typeof o.maintenance === "object" ? o.maintenance : {};
    const pick = (schema, v, fallback) => {
        const r = schema.safeParse(v);
        return r.success ? r.data : fallback;
    };
    const s = exports.adminSettingsSchema.shape;
    const f = s.freeLimits.shape;
    return {
        siteName: pick(s.siteName, o.siteName, d.siteName),
        supportEmail: pick(s.supportEmail, o.supportEmail, d.supportEmail),
        freeLimits: {
            pdfExportsPerMonth: live ? live.pdfExportsPerMonth : pick(f.pdfExportsPerMonth, fl.pdfExportsPerMonth, d.freeLimits.pdfExportsPerMonth),
            audioMinutesPerMonth: pick(f.audioMinutesPerMonth, fl.audioMinutesPerMonth, d.freeLimits.audioMinutesPerMonth),
            maxResumes: pick(f.maxResumes, fl.maxResumes, d.freeLimits.maxResumes),
            watermark: live ? live.watermark : pick(f.watermark, fl.watermark, d.freeLimits.watermark),
            maxSectionsForFreePdf: pick(f.maxSectionsForFreePdf, fl.maxSectionsForFreePdf, d.freeLimits.maxSectionsForFreePdf),
            enforceFreeSectionLimit: pick(f.enforceFreeSectionLimit, fl.enforceFreeSectionLimit, d.freeLimits.enforceFreeSectionLimit),
        },
        registrationOpen: pick(s.registrationOpen, o.registrationOpen, d.registrationOpen),
        maintenance: {
            enabled: pick(s.maintenance.shape.enabled, mt.enabled, d.maintenance.enabled),
            message: pick(s.maintenance.shape.message, mt.message, d.maintenance.message) || d.maintenance.message,
        },
    };
}
async function getAdminSettings(fresh = false) {
    if (!fresh && cache && Date.now() - cache.at < TTL_MS)
        return cache.value;
    let raw = null;
    try {
        raw = (await prisma_1.prisma.appSetting.findUnique({ where: { key: KEY } }))?.value ?? null;
    }
    catch {
        // Table not reachable: defaults keep sign-ups and the site working.
    }
    const exp = await (0, exportSettings_1.getExportSettings)();
    const value = normalizeAdminSettings(raw, { pdfExportsPerMonth: exp.maxExports.free, watermark: exp.watermarkFree });
    cache = { at: Date.now(), value };
    return value;
}
async function saveAdminSettings(input) {
    const clean = exports.adminSettingsSchema.parse(input);
    const stored = {
        siteName: clean.siteName,
        supportEmail: clean.supportEmail,
        freeLimits: {
            audioMinutesPerMonth: clean.freeLimits.audioMinutesPerMonth,
            maxResumes: clean.freeLimits.maxResumes,
            maxSectionsForFreePdf: clean.freeLimits.maxSectionsForFreePdf,
            enforceFreeSectionLimit: clean.freeLimits.enforceFreeSectionLimit,
        },
        registrationOpen: clean.registrationOpen,
        maintenance: clean.maintenance,
    };
    await prisma_1.prisma.appSetting.upsert({
        where: { key: KEY },
        create: { key: KEY, value: stored },
        update: { value: stored },
    });
    const exp = await (0, exportSettings_1.getExportSettings)();
    if (exp.maxExports.free !== clean.freeLimits.pdfExportsPerMonth || exp.watermarkFree !== clean.freeLimits.watermark) {
        await (0, exportSettings_1.saveExportSettings)({ ...exp, watermarkFree: clean.freeLimits.watermark, maxExports: { ...exp.maxExports, free: clean.freeLimits.pdfExportsPerMonth } });
    }
    cache = null;
    return getAdminSettings(true);
}
/**
 * Free-plan section limit for PDF download for one account: 0 = unlimited (Pro, Admin, switched off, or 0).
 * A settings read error falls back to the default limit for Free accounts.
 */
async function pdfSectionLimitFor(role, billingPlan) {
    const plan = (0, exportSettings_1.exportPlanOf)(role, billingPlan);
    let fl = exports.DEFAULT_ADMIN_SETTINGS.freeLimits;
    try {
        fl = (await getAdminSettings()).freeLimits;
    }
    catch {
        // keep defaults
    }
    return (0, sectionLimit_1.effectiveSectionLimit)(plan, { enabled: fl.enforceFreeSectionLimit, max: fl.maxSectionsForFreePdf });
}
/** False when an admin turned new sign-ups off. Fails open (a settings read error never blocks sign-ups). */
async function registrationOpen() {
    try {
        return (await getAdminSettings()).registrationOpen;
    }
    catch {
        return true;
    }
}
/** "Configured" / "Not configured" from env presence only. Never returns a secret value. */
function integrationStatus() {
    const has = (...v) => v.some((x) => typeof x === "string" && x.trim().length > 0);
    return [
        { key: "smtp", label: "SMTP email", configured: (0, mailer_1.mailConfigured)() },
        { key: "google", label: "Google sign-in", configured: Boolean(env_1.env.googleClientId && env_1.env.googleClientSecret) },
        { key: "facebook", label: "Facebook sign-in", configured: Boolean(env_1.env.facebookAppId && env_1.env.facebookAppSecret) },
        {
            key: "analytics",
            label: "Google Analytics",
            configured: has(process.env.NEXT_PUBLIC_GA_ID, process.env.GA_MEASUREMENT_ID, process.env.GA_ID),
        },
    ];
}
