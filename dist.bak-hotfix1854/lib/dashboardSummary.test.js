"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const dashboardSummary_1 = require("./dashboardSummary");
const templateStarter_1 = require("../shared/templateStarter");
const sampleMarks_1 = require("../shared/sampleMarks");
const exportSettings_1 = require("./exportSettings");
const full = {
    sections: [
        { id: "h", type: "header", fullName: "Ayesha Khan", title: "Product Designer", contact: { email: "a@example.com", phone: "+92 300 0000000" } },
        { id: "s", type: "summary", title: "Summary", content: "Designer with eight years of experience shipping B2B products end to end." },
        {
            id: "e",
            type: "experience",
            title: "Experience",
            items: [{ id: "e1", title: "Lead Designer", company: "Acme", startDate: "", endDate: "", location: "", bullets: ["Shipped A", "Grew B by 20%", "Led C"] }],
        },
        { id: "ed", type: "education", title: "Education", items: [{ id: "d1", degree: "BS Design", school: "NCA", startDate: "", endDate: "", location: "" }] },
        { id: "sk", type: "skills", title: "Skills", categories: [{ id: "c", name: "Core", skills: ["Figma", "UX", "UI", "Research", "Prototyping"] }] },
        { id: "l", type: "languages", title: "Languages", items: [{ id: "l1", name: "English", level: "Fluent", proficiency: 5 }] },
    ],
    leftColumnIds: [],
    rightColumnIds: [],
};
(0, node_test_1.default)("dashboard: a fully written resume scores 100", () => {
    const r = (0, dashboardSummary_1.resumeReadiness)(full);
    strict_1.default.equal(r.score, 100);
    strict_1.default.ok(r.checks.every((c) => c.done));
});
(0, node_test_1.default)("dashboard: score is deterministic and drops with missing sections", () => {
    const partial = { ...full, sections: full.sections.filter((s) => s.type !== "skills" && s.type !== "summary") };
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(partial).score, 70);
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(partial).score, (0, dashboardSummary_1.resumeReadiness)(partial).score);
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(null).score, 0);
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)({ sections: "x" }).score, 0);
});
(0, node_test_1.default)("dashboard: untouched template sample text never counts", () => {
    // A fresh template: every text field still carries its sample mark.
    const sample = (0, sampleMarks_1.markSampleContent)(structuredClone(full));
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(sample).score, 0);
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(sample).headline, null);
});
(0, node_test_1.default)("dashboard: headline is the job title the user wrote, never starter text", () => {
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(full).headline, "Product Designer");
    for (const id of Object.keys(templateStarter_1.LANDING_PRESETS)) {
        const r = (0, dashboardSummary_1.resumeReadiness)((0, templateStarter_1.buildTemplateContent)(id), (0, dashboardSummary_1.starterTexts)(`tmpl-landing-${id}`));
        strict_1.default.equal(r.headline, null, id);
    }
});
(0, node_test_1.default)("dashboard: profile checklist percentage", () => {
    const p = (0, dashboardSummary_1.profileSteps)({ name: "A", location: "Karachi", emailVerified: true, resumeCount: 1, bestScore: 90, pdfExportsEver: 2 });
    strict_1.default.equal(p.pct, 100);
    const q = (0, dashboardSummary_1.profileSteps)({ name: null, location: null, emailVerified: false, resumeCount: 0, bestScore: 0, pdfExportsEver: 0 });
    strict_1.default.equal(q.pct, 17);
    strict_1.default.equal(q.steps[0].done, true);
});
(0, node_test_1.default)("dashboard: billing plan PRO uses the Pro export limit", () => {
    const s = (0, exportSettings_1.normalizeExportSettings)({ maxExports: { free: 5, pro: 0 } });
    strict_1.default.equal((0, exportSettings_1.exportLimitFor)(s, "user", "FREE"), 5);
    strict_1.default.equal((0, exportSettings_1.exportLimitFor)(s, "user", "PRO"), 0);
    strict_1.default.equal((0, exportSettings_1.exportPlanOf)("admin", "FREE"), "admin");
    strict_1.default.equal((0, dashboardSummary_1.startOfNextUtcMonth)(new Date("2026-12-15T10:00:00Z")).toISOString(), "2027-01-01T00:00:00.000Z");
});
(0, node_test_1.default)("dashboard: untouched landing-template starter text never counts", () => {
    const starter = (0, dashboardSummary_1.starterTexts)("tmpl-landing-executive-navy");
    strict_1.default.ok(starter && starter.size > 10);
    const fresh = (0, templateStarter_1.buildTemplateContent)("executive-navy");
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(fresh, starter).score, 0);
    // The user types their own name and title: only that part counts.
    const edited = structuredClone(fresh);
    const header = edited.sections.find((s) => s.type === "header");
    header.fullName = "Muhammad Ali";
    header.title = "Operations Lead";
    strict_1.default.equal((0, dashboardSummary_1.resumeReadiness)(edited, starter).score, 15);
    strict_1.default.equal((0, dashboardSummary_1.starterTexts)("tmpl-unknown"), undefined);
});
