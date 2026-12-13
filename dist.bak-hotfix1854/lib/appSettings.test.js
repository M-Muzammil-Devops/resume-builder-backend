"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const appSettings_1 = require("./appSettings");
(0, node_test_1.default)("admin settings: defaults when nothing is stored", () => {
    strict_1.default.deepEqual((0, appSettings_1.normalizeAdminSettings)(null), appSettings_1.DEFAULT_ADMIN_SETTINGS);
    strict_1.default.equal(appSettings_1.DEFAULT_ADMIN_SETTINGS.siteName, "CVotter");
    strict_1.default.equal(appSettings_1.DEFAULT_ADMIN_SETTINGS.freeLimits.pdfExportsPerMonth, 5);
    strict_1.default.equal(appSettings_1.DEFAULT_ADMIN_SETTINGS.registrationOpen, true);
    strict_1.default.equal(appSettings_1.DEFAULT_ADMIN_SETTINGS.maintenance.enabled, false);
});
(0, node_test_1.default)("admin settings: bad stored fields fall back one by one", () => {
    const v = (0, appSettings_1.normalizeAdminSettings)({ siteName: "", supportEmail: "nope", registrationOpen: false, freeLimits: { maxResumes: -1, audioMinutesPerMonth: 30 } });
    strict_1.default.equal(v.siteName, "CVotter");
    strict_1.default.equal(v.supportEmail, "");
    strict_1.default.equal(v.registrationOpen, false);
    strict_1.default.equal(v.freeLimits.maxResumes, 5);
    strict_1.default.equal(v.freeLimits.audioMinutesPerMonth, 30);
});
(0, node_test_1.default)("admin settings: live export values win for PDF limit and watermark", () => {
    const v = (0, appSettings_1.normalizeAdminSettings)({ freeLimits: { pdfExportsPerMonth: 9, watermark: true } }, { pdfExportsPerMonth: 0, watermark: false });
    strict_1.default.equal(v.freeLimits.pdfExportsPerMonth, 0);
    strict_1.default.equal(v.freeLimits.watermark, false);
});
(0, node_test_1.default)("admin settings: schema rejects a bad support email", () => {
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...appSettings_1.DEFAULT_ADMIN_SETTINGS, supportEmail: "x@" }).success, false);
    strict_1.default.equal(appSettings_1.adminSettingsSchema.safeParse({ ...appSettings_1.DEFAULT_ADMIN_SETTINGS, supportEmail: "help@example.com" }).success, true);
});
