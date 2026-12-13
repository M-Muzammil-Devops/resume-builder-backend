"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const sectionLimit_1 = require("./sectionLimit");
const defaults_1 = require("./defaults");
const header = { type: "header", id: "header", fullName: "A", title: "", contact: {} };
const resume = (...types) => ({
    sections: [header, ...types.map((type, i) => ({ type, id: `${type}_${i}`, title: type.toUpperCase(), items: [] }))],
    leftColumnIds: [],
    rightColumnIds: [],
});
(0, node_test_1.default)("section count: Header / Personal Info is never counted", () => {
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)({ sections: [header] }), 0);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(resume("summary")), 1);
});
(0, node_test_1.default)("section count: filled and empty sections both count", () => {
    const r = resume("summary", "experience", "education", "skills");
    r.sections[1].content = "Filled summary";
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(r), 4);
    const withEmpty = resume("summary", "experience", "education", "skills", "projects");
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(withEmpty), 5);
});
(0, node_test_1.default)("section count: custom sections count, repeated ids count once, junk is ignored", () => {
    const r = resume("summary", "custom", "custom");
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(r), 3);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)({ sections: [header, { type: "summary", id: "s" }, { type: "summary", id: "s" }] }), 1);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)({ sections: [null, 3, {}, { type: "" }, { id: "x" }] }), 0);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(null), 0);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)({}), 0);
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)({ sections: "nope" }), 0);
});
(0, node_test_1.default)("section count: the starter sample has 7 sections (Summary onwards)", () => {
    strict_1.default.equal((0, sectionLimit_1.countResumeSections)(defaults_1.SAMPLE_DEVOPS_CONTENT), defaults_1.SAMPLE_DEVOPS_CONTENT.sections.filter((s) => s.type !== "header").length);
});
(0, node_test_1.default)("section limit: 0-4 allowed, 5+ blocked for Free with the default limit 4", () => {
    const limit = (0, sectionLimit_1.effectiveSectionLimit)("free", { enabled: true, max: sectionLimit_1.DEFAULT_FREE_PDF_SECTION_LIMIT });
    strict_1.default.equal(limit, 4);
    for (const n of [0, 1, 2, 3, 4])
        strict_1.default.equal((0, sectionLimit_1.sectionLimitBlocked)(n, limit), false, `${n} sections`);
    for (const n of [5, 6, 12])
        strict_1.default.equal((0, sectionLimit_1.sectionLimitBlocked)(n, limit), true, `${n} sections`);
});
(0, node_test_1.default)("section limit: Pro and Admin are never limited; off or 0 means unlimited", () => {
    strict_1.default.equal((0, sectionLimit_1.effectiveSectionLimit)("pro", { enabled: true, max: 4 }), 0);
    strict_1.default.equal((0, sectionLimit_1.effectiveSectionLimit)("admin", { enabled: true, max: 4 }), 0);
    strict_1.default.equal((0, sectionLimit_1.effectiveSectionLimit)("free", { enabled: false, max: 4 }), 0);
    strict_1.default.equal((0, sectionLimit_1.effectiveSectionLimit)("free", { enabled: true, max: 0 }), 0);
    strict_1.default.equal((0, sectionLimit_1.sectionLimitBlocked)(50, 0), false);
});
(0, node_test_1.default)("section limit: message names the limit and the count", () => {
    strict_1.default.equal((0, sectionLimit_1.sectionLimitMessage)(4, 6), "Your Free plan allows up to 4 sections for PDF download. This resume has 6 sections. Upgrade your plan to download.");
    strict_1.default.match((0, sectionLimit_1.sectionLimitMessage)(1, 1), /up to 1 section for .* has 1 section\./);
});
(0, node_test_1.default)("section limit: backend and frontend copies are identical", () => {
    const fe = node_path_1.default.resolve(__dirname, "../../../resume-builder-frontend/src/shared/sectionLimit.ts");
    if (!(0, node_fs_1.existsSync)(fe))
        return;
    strict_1.default.equal((0, node_fs_1.readFileSync)(fe, "utf8").replace(/\r\n/g, "\n"), (0, node_fs_1.readFileSync)(node_path_1.default.join(__dirname, "sectionLimit.ts"), "utf8").replace(/\r\n/g, "\n"));
});
