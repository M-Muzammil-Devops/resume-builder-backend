"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const shared_1 = require("../shared");
const export_1 = require("../routes/export");
const TWO_COL = /<div style="display:flex;gap:[^"]*;align-items:flex-start">/;
/** The user's Emerald Numbered resume: single column, but with ids spread over both lists. */
function emeraldUserDoc() {
    const c = (0, shared_1.buildTemplateContent)("emerald-numbered");
    // The Emerald starter only has the previewed sections; this user also added the others.
    const extra = (0, shared_1.buildTemplateContent)("generic-starter").sections.filter((s) => !c.sections.some((x) => x.type === s.type));
    c.sections = [...c.sections, ...extra];
    const id = (type) => c.sections.find((s) => s.type === type)?.id;
    c.leftColumnIds = ["summary", "skills", "education", "certifications"].map(id).filter(Boolean);
    c.rightColumnIds = ["achievements", "languages", "experience"].map(id).filter(Boolean);
    return { c, id };
}
(0, node_test_1.default)("one column rule is shared: single layout, single-column templates, empty side column", () => {
    strict_1.default.equal((0, shared_1.isSingleColumnLayout)("numbered", "single", 3), true);
    strict_1.default.equal((0, shared_1.isSingleColumnLayout)("single-column", "wide-left", 4), true);
    strict_1.default.equal((0, shared_1.isSingleColumnLayout)("high-performer", "wide-left", 0), true);
    strict_1.default.equal((0, shared_1.isSingleColumnLayout)("high-performer", "wide-left", 2), false);
    strict_1.default.equal((0, shared_1.isSingleColumnLayout)("numbered", "equal", 1), false);
});
(0, node_test_1.default)("single-column export reads left then right in one column (matches canvas + modal)", () => {
    const { c } = emeraldUserDoc();
    const html = (0, export_1.resumeToHtml)(c, { columnLayout: "single" }, "R", "numbered");
    strict_1.default.doesNotMatch(html, TWO_COL);
    const cols = (0, shared_1.resolveColumns)(c, "single");
    const expected = [...cols.left, ...cols.right]
        .map((sid) => c.sections.find((s) => s.id === sid))
        .filter((s) => Boolean(s) && !(0, shared_1.isEmptySection)(s))
        .map((s) => String(s.title || "").trim().toLowerCase());
    const headings = [...html.matchAll(/<h2[^>]*>([\s\S]*?)<\/h2>/g)].map((m) => m[1].replace(/<[^>]+>/g, "").replace(/&amp;/g, "&").trim().toLowerCase());
    strict_1.default.deepEqual(headings.slice(0, expected.length), expected, "export order = modal order");
    // Experience was last in the user's lists, so it is last on the page too (not missing).
    strict_1.default.ok(headings.some((h) => /experience/.test(h)), "experience is rendered");
});
(0, node_test_1.default)("switching to two columns renders two columns in the export", () => {
    const { c } = emeraldUserDoc();
    const split = (0, shared_1.splitIntoTwoColumns)(c);
    const html = (0, export_1.resumeToHtml)({ ...c, leftColumnIds: split.left, rightColumnIds: split.right }, { columnLayout: "wide-left" }, "R", "numbered");
    strict_1.default.match(html, TWO_COL);
});
(0, node_test_1.default)("an empty side column is a real one-column choice, not refilled with defaults", () => {
    const { c } = emeraldUserDoc();
    const all = [...c.leftColumnIds, ...c.rightColumnIds];
    const html = (0, export_1.resumeToHtml)({ ...c, leftColumnIds: all, rightColumnIds: [] }, { columnLayout: "wide-left" }, "R", "high-performer");
    strict_1.default.doesNotMatch(html, TWO_COL);
});
(0, node_test_1.default)("splitIntoTwoColumns keeps every section once, both columns non-empty, order kept", () => {
    const { c } = emeraldUserDoc();
    const all = (0, shared_1.resolveColumns)(c, "single");
    const order = [...all.left, ...all.right];
    const split = (0, shared_1.splitIntoTwoColumns)(c);
    strict_1.default.ok(split.left.length > 0 && split.right.length > 0);
    strict_1.default.deepEqual([...split.left, ...split.right].sort(), [...order].sort());
    const rank = (x) => order.indexOf(x);
    for (const col of [split.left, split.right]) {
        strict_1.default.deepEqual([...col].sort((a, b) => rank(a) - rank(b)), col);
    }
    const typeOf = (x) => c.sections.find((s) => s.id === x)?.type;
    strict_1.default.ok(split.left.map(typeOf).includes("experience"), "experience stays in the main column");
    const preferred = (0, shared_1.splitIntoTwoColumns)(c, ["languages"]);
    strict_1.default.deepEqual(preferred.right.map(typeOf), ["languages"]);
});
(0, node_test_1.default)("empty certification date / credential URL placeholders never reach the export", () => {
    const { c } = emeraldUserDoc();
    const cert = c.sections.find((s) => s.type === "certifications");
    strict_1.default.ok(cert, "emerald has certifications");
    cert.items = [{ ...cert.items[0], id: "cx", date: "", url: "", credentialUrl: "" }];
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)(c, { columnLayout: "single" }, "R", "numbered"));
    strict_1.default.doesNotMatch(text, /Credential URL/i);
    strict_1.default.doesNotMatch(text, /(^|\n)\s*Date\s*($|\n)/);
});
