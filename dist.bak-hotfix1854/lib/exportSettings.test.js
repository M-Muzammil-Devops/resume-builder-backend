"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const exportSettings_1 = require("./exportSettings");
(0, node_test_1.default)("stored export settings merge over the defaults", () => {
    strict_1.default.deepEqual((0, exportSettings_1.normalizeExportSettings)(null), exportSettings_1.DEFAULT_EXPORT_SETTINGS);
    const s = (0, exportSettings_1.normalizeExportSettings)({ watermarkFree: true, maxExports: { free: 5 } });
    strict_1.default.equal(s.watermarkFree, true);
    strict_1.default.deepEqual(s.maxExports, { free: 5, pro: 0 });
    strict_1.default.equal(s.defaultPageSize, "A4");
    // Invalid values never break exports.
    strict_1.default.deepEqual((0, exportSettings_1.normalizeExportSettings)({ marginMm: 999 }), exportSettings_1.DEFAULT_EXPORT_SETTINGS);
});
(0, node_test_1.default)("export limits per plan", () => {
    const s = (0, exportSettings_1.normalizeExportSettings)({ maxExports: { free: 3, pro: 50 } });
    strict_1.default.equal((0, exportSettings_1.exportLimitFor)(s, "user"), 3);
    strict_1.default.equal((0, exportSettings_1.exportLimitFor)(s, "pro"), 50);
    strict_1.default.equal((0, exportSettings_1.exportLimitFor)(s, "admin"), 0);
    strict_1.default.equal((0, exportSettings_1.startOfUtcMonth)(new Date("2026-11-24T10:00:00Z")).toISOString(), "2026-11-01T00:00:00.000Z");
});
