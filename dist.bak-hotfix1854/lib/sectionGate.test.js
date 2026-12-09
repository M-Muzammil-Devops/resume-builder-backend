"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const sectionGate_1 = require("./sectionGate");
const appSettings_1 = require("./appSettings");
const exportSettings_1 = require("./exportSettings");
const header = { type: "header", id: "header", fullName: "Jane", title: "Engineer", contact: { email: "j@x.io" } };
const make = (n, emptyLast = false) => ({
    sections: [
        header,
        ...Array.from({ length: n }, (_, i) => ({
            type: i === 0 ? "summary" : "experience",
            id: `s${i}`,
            title: `S${i}`,
            ...(emptyLast && i === n - 1 ? { items: [] } : { content: "filled", items: [{ id: "x", title: "Job" }] }),
        })),
    ],
    leftColumnIds: [],
    rightColumnIds: [],
});
const defaults = appSettings_1.DEFAULT_ADMIN_SETTINGS.freeLimits;
(0, node_test_1.default)("defaults: limit 4, switched on", () => {
    strict_1.default.equal(defaults.maxSectionsForFreePdf, 4);
    strict_1.default.equal(defaults.enforceFreeSectionLimit, true);
    strict_1.default.deepEqual((0, appSettings_1.normalizeAdminSettings)(null).freeLimits.maxSectionsForFreePdf, 4);
});
(0, node_test_1.default)("Free user with 4 sections: allowed", () => {
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", defaults, make(4)), null);
});
(0, node_test_1.default)("Free user with 5 sections incl. an empty one: blocked with SECTION_LIMIT", () => {
    const body = (0, sectionGate_1.sectionLimitDecision)("free", defaults, make(5, true));
    strict_1.default.ok(body);
    strict_1.default.equal(body.error, "SECTION_LIMIT");
    strict_1.default.equal(body.code, "SECTION_LIMIT");
    strict_1.default.equal(body.limit, 4);
    strict_1.default.equal(body.count, 5);
    strict_1.default.match(body.message, /allows up to 4 sections .* has 5 sections\. Upgrade your plan to download\./);
});
(0, node_test_1.default)("Header / Personal Info is excluded from the count", () => {
    const four = make(4);
    strict_1.default.equal(four.sections.length, 5);
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", defaults, four), null);
});
(0, node_test_1.default)("Pro and Admin with 6 sections: allowed", () => {
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("pro", defaults, make(6)), null);
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("admin", defaults, make(6)), null);
    strict_1.default.equal((0, exportSettings_1.exportPlanOf)("user", "PRO"), "pro");
    strict_1.default.equal((0, exportSettings_1.exportPlanOf)("admin", "FREE"), "admin");
    strict_1.default.equal((0, exportSettings_1.exportPlanOf)("user", "FREE"), "free");
});
(0, node_test_1.default)("Admin changes the limit to 6 or 0, or switches it off: applied at once", () => {
    const six = (0, appSettings_1.normalizeAdminSettings)({ freeLimits: { maxSectionsForFreePdf: 6 } }).freeLimits;
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", six, make(6)), null);
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", six, make(7))?.limit, 6);
    const zero = (0, appSettings_1.normalizeAdminSettings)({ freeLimits: { maxSectionsForFreePdf: 0 } }).freeLimits;
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", zero, make(20)), null);
    const off = (0, appSettings_1.normalizeAdminSettings)({ freeLimits: { enforceFreeSectionLimit: false } }).freeLimits;
    strict_1.default.equal((0, sectionGate_1.sectionLimitDecision)("free", off, make(20)), null);
});
(0, node_test_1.default)("settings schema: section limit is a whole number 0-100 and the switch a boolean", () => {
    const base = { ...appSettings_1.DEFAULT_ADMIN_SETTINGS, freeLimits: { ...defaults } };
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse(base).success, true);
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...base, freeLimits: { ...defaults, maxSectionsForFreePdf: -1 } }).success, false);
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...base, freeLimits: { ...defaults, maxSectionsForFreePdf: 2.5 } }).success, false);
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...base, freeLimits: { ...defaults, maxSectionsForFreePdf: 101 } }).success, false);
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...base, freeLimits: { ...defaults, enforceFreeSectionLimit: "yes" } }).success, false);
    const bad = (0, appSettings_1.normalizeAdminSettings)({ freeLimits: { maxSectionsForFreePdf: "x", enforceFreeSectionLimit: 1 } }).freeLimits;
    strict_1.default.equal(bad.maxSectionsForFreePdf, 4);
    strict_1.default.equal(bad.enforceFreeSectionLimit, true);
});
