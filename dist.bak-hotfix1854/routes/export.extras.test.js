"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const export_1 = require("./export");
const exportSettings_1 = require("../lib/exportSettings");
(0, node_test_1.default)("watermark only for free accounts when enabled", () => {
    const on = (0, exportSettings_1.normalizeExportSettings)({ watermarkFree: true });
    strict_1.default.equal((0, export_1.pdfExtrasFor)(on, "user").watermark, "Made with CVotter");
    strict_1.default.equal((0, export_1.pdfExtrasFor)(on, "admin").watermark, null);
    strict_1.default.equal((0, export_1.pdfExtrasFor)((0, exportSettings_1.normalizeExportSettings)({}), "user").watermark, null);
});
(0, node_test_1.default)("extra margin scales the page to fit", () => {
    strict_1.default.equal((0, export_1.marginScale)("A4", 0), 1);
    strict_1.default.equal((0, export_1.marginScale)("A4", 10), (210 - 20) / 210);
    strict_1.default.ok((0, export_1.marginScale)("US Letter", 30) < 1);
});
