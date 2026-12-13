"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const shared_1 = require("../shared");
const sampleText_1 = require("./sampleText");
const resumeContent_1 = require("./resumeContent");
const export_1 = require("../routes/export");
const sec = (c, type) => c.sections.find((s) => s.type === type);
const exportText = (c) => (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(c), {}, "R"));
(0, node_test_1.default)("every landing template ships role-specific starter content", () => {
    for (const id of Object.keys(shared_1.LANDING_PRESETS)) {
        const sample = shared_1.TEMPLATE_SAMPLES[id];
        strict_1.default.ok(sample, `${id} has no starter content`);
        const c = (0, shared_1.buildTemplateContent)(id);
        strict_1.default.equal(sec(c, "header").fullName, sample.fullName, id);
        strict_1.default.notEqual(sec(c, "header").fullName, "YOUR NAME", id);
        const exp = sec(c, "experience").items;
        strict_1.default.ok(exp.length >= 3, `${id} needs 3+ experiences`);
        for (const item of exp)
            strict_1.default.ok(item.bullets.length >= 3, `${id}/${item.id} needs 3+ bullets`);
        strict_1.default.ok(sec(c, "education").items.length >= 1, id);
        strict_1.default.ok(sec(c, "skills").categories.length >= 1, id);
        // Landing-match: the starter holds exactly the sections the preview shows (no orphan page).
        const preset = shared_1.LANDING_PRESETS[id];
        const shown = [...preset.leftColumnIds, ...preset.rightColumnIds].sort();
        const body = c.sections.filter((s) => s.type !== "header").map((s) => s.id).sort();
        strict_1.default.deepEqual(body, shown, `${id}: starter sections must match the preview columns`);
        strict_1.default.ok(sec(c, "summary").content.length > 120, id);
        // ids stay unique per list so sample marks and editor paths never collide
        for (const s of c.sections) {
            const list = (s.items || s.categories || []);
            strict_1.default.equal(new Set(list.map((x) => x.id)).size, list.length, `${id}/${s.id} duplicate ids`);
        }
    }
});
(0, node_test_1.default)("starter content uses example contact details only", () => {
    for (const [id, sample] of Object.entries(shared_1.TEMPLATE_SAMPLES)) {
        strict_1.default.match(sample.contact.email || "", /@example\.com$/, id);
        strict_1.default.equal(/muzammil/i.test(JSON.stringify(sample)), false, `${id} contains personal data`);
    }
});
(0, node_test_1.default)("untouched template starter text is kept in the export (usable as-is)", () => {
    for (const id of Object.keys(shared_1.LANDING_PRESETS)) {
        const c = (0, resumeContent_1.storedResumeContent)((0, shared_1.buildTemplateContent)(id));
        strict_1.default.ok(c.sampleFields, `${id} keeps provenance mode`);
        const sample = shared_1.TEMPLATE_SAMPLES[id];
        for (const value of Object.values(c.sampleFields)) {
            strict_1.default.equal(JSON.stringify(sample).includes(JSON.stringify(value)), false, `${id}: template text "${value}" is marked as sample`);
        }
        const text = exportText(c);
        for (const keep of [sample.fullName, sample.summary.slice(0, 40), sample.experience[0].bullets[0].slice(0, 40), sample.experience[0].company, sample.contact.email, sample.experience[0].startDate]) {
            strict_1.default.ok(text.includes(keep), `${id}: "${keep}" missing from export`);
        }
        for (const bad of ["Company Name", "University Name", "hello@email.com", "Senior Role Title", "YOUR NAME"]) {
            strict_1.default.equal(text.includes(bad), false, `${id}: generic placeholder "${bad}" leaked`);
        }
    }
});
(0, node_test_1.default)("edited template fields are kept along with the untouched template text", () => {
    const sample = shared_1.TEMPLATE_SAMPLES["emerald-numbered"];
    let c = (0, resumeContent_1.storedResumeContent)((0, shared_1.buildTemplateContent)("emerald-numbered"));
    sec(c, "header").fullName = "Ayesha Khan";
    const exp = sec(c, "experience").items[0];
    exp.company = "Indus Cloud";
    exp.bullets[0] = `${exp.bullets[0]} Reviewed.`;
    c = (0, resumeContent_1.storedResumeContent)((0, shared_1.pruneSampleMarks)(c));
    const text = exportText(c);
    strict_1.default.match(text, /Ayesha Khan/);
    strict_1.default.match(text, /Indus Cloud/);
    strict_1.default.match(text, /Reviewed\./);
    strict_1.default.ok(text.includes(sample.experience[1].bullets[0]));
    strict_1.default.equal(text.includes(sample.fullName), false);
});
(0, node_test_1.default)("generic placeholders added by a template (nationality / DOB hints) stay marked", () => {
    const c = (0, shared_1.buildTemplateContent)("saffron-line");
    const marked = Object.values(c.sampleFields || {});
    strict_1.default.equal(marked.includes("Lorenzo Bianchi"), false);
    strict_1.default.equal(marked.includes("Italian"), false);
});
(0, node_test_1.default)("Emerald Numbered design keeps its numbered headings and initials badge after save", () => {
    const design = (0, resumeContent_1.storedResumeDesign)((0, shared_1.buildTemplateDesign)("emerald-numbered"));
    strict_1.default.equal(design.sectionHeadingStyle, "numbered");
    strict_1.default.equal(design.headerMonogram, true);
    strict_1.default.equal(design.columnLayout, "single");
    const c = (0, shared_1.buildTemplateContent)("emerald-numbered");
    strict_1.default.equal(sec(c, "skills").settings.skillsLayout, "underline");
    // The initials square is the photo slot, so Photo is on by default (no duplicate box).
    strict_1.default.equal(sec(c, "header").settings.photo, true);
});
(0, node_test_1.default)("catalog adds the Numbered layout without shifting existing template ids", () => {
    const numbered = shared_1.TEMPLATES.filter((t) => t.layoutKey === "numbered");
    strict_1.default.deepEqual(numbered.map((t) => t.id), ["tmpl-devops-numbered", "tmpl-cloud-numbered", "tmpl-sre-numbered", "tmpl-platform-numbered"]);
    strict_1.default.ok(shared_1.TEMPLATES.some((t) => t.id === "tmpl-devops-high-performer"));
    strict_1.default.ok(shared_1.TEMPLATES.some((t) => t.id === "tmpl-cloud-high-performer-12"));
    strict_1.default.equal(new Set(shared_1.TEMPLATES.map((t) => t.id)).size, shared_1.TEMPLATES.length);
});
(0, node_test_1.default)("BUG-1280 every template renders the same sections in the PDF/canvas as in the TXT export", () => {
    for (const id of Object.keys(shared_1.LANDING_PRESETS)) {
        const content = (0, resumeContent_1.storedResumeContent)((0, shared_1.buildTemplateContent)(id));
        const design = (0, shared_1.buildTemplateDesign)(id);
        const exported = (0, sampleText_1.scrubSampleText)(content);
        const txtSections = exported.sections.filter((s) => s.type !== "header" && !(0, shared_1.isEmptySection)(s)).map((s) => s.id).sort();
        // what ResumeCanvas (editor, preview, print/[id] PDF) lays out, minus empty sections it skips read-only
        const cols = (0, shared_1.resolveColumns)(exported, design.columnLayout);
        const byId = new Map(exported.sections.map((s) => [s.id, s]));
        const rendered = [...cols.left, ...cols.right].filter((sid) => !(0, shared_1.isEmptySection)(byId.get(sid))).sort();
        strict_1.default.deepEqual(rendered, txtSections, `${id}: canvas/PDF and TXT sections differ`);
        const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)(exported, design, "R"));
        for (const sid of txtSections) {
            const title = String(byId.get(sid).title || "").trim();
            strict_1.default.ok(text.toLowerCase().includes(title.toLowerCase()), `${id}: "${title}" missing from TXT`);
        }
    }
});
(0, node_test_1.default)("BUG-1280 sections in neither column list join the main column once, in order", () => {
    // Generic starter (no landing preset) still carries every section type.
    const c = (0, shared_1.buildTemplateContent)("generic-starter");
    const cols = (0, shared_1.resolveColumns)({ ...c, leftColumnIds: ["summary", "summary", "ghost"], rightColumnIds: [] }, "single");
    strict_1.default.equal(cols.left[0], "summary");
    strict_1.default.equal(cols.left.filter((x) => x === "summary").length, 1);
    strict_1.default.equal(cols.left.includes("ghost"), false);
    strict_1.default.ok(cols.left.includes("projects") && cols.left.includes("interests") && cols.left.includes("languages"));
    const wide = (0, shared_1.resolveColumns)({ ...c, leftColumnIds: ["skills"], rightColumnIds: ["experience"] }, "wide-right");
    strict_1.default.deepEqual(wide.left, ["skills"]);
    strict_1.default.ok(wide.right.includes("projects"));
});
(0, node_test_1.default)("BUG-704 Letter, letter and US Letter all mean US Letter", () => {
    for (const v of ["US Letter", "Letter", "letter", " LETTER ", "us-letter"]) {
        strict_1.default.equal((0, shared_1.isLetterPage)(v), true, v);
        strict_1.default.equal((0, shared_1.normalizePageSize)(v), "US Letter", v);
    }
    for (const v of ["A4", "a4", "", undefined, "Legal"])
        strict_1.default.equal((0, shared_1.normalizePageSize)(v), "A4", String(v));
    strict_1.default.equal((0, resumeContent_1.storedResumeDesign)({ pageSize: "letter" }).pageSize, "US Letter");
    strict_1.default.match((0, export_1.resumeToHtml)({ sections: [] }, { pageSize: "Letter" }, "R"), /size: 8\.5in 11in/);
});
(0, node_test_1.default)("photo-restore: templates designed with a photo start with their same-origin sample headshot", async () => {
    const { safeImageUrl } = await Promise.resolve().then(() => __importStar(require("./resumeSchema")));
    const { applyPresetStructure, LANDING_PRESETS: P } = await Promise.resolve().then(() => __importStar(require("../shared")));
    const withPhoto = ["marketing-cyan", "executive-navy", "steady-form", "saffron-line"];
    for (const id of withPhoto) {
        const c = (0, shared_1.buildTemplateContent)(id);
        const header = sec(c, "header");
        strict_1.default.equal(header.photoUrl, `/templates/photos/${id}.webp`, id);
        strict_1.default.notEqual(header.settings?.photo, false, `${id}: photo slot on`);
        // Survives the save sanitizer and stays in the export (template content is real content).
        const stored = (0, resumeContent_1.storedResumeContent)(c);
        strict_1.default.equal(sec(stored, "header").photoUrl, header.photoUrl, `${id}: kept on save`);
        strict_1.default.ok((0, export_1.resumeToHtml)(stored, (0, shared_1.buildTemplateDesign)(id), "R").includes(`src="/templates/photos/${id}.webp"`), `${id}: in export`);
    }
    for (const id of Object.keys(shared_1.LANDING_PRESETS).filter((x) => !withPhoto.includes(x))) {
        strict_1.default.equal(sec((0, shared_1.buildTemplateContent)(id), "header").photoUrl || "", "", `${id}: no sample photo`);
    }
    strict_1.default.equal(safeImageUrl("/templates/photos/../secret.webp"), "");
    strict_1.default.equal(safeImageUrl("/templates/photos/x.svg"), "");
    strict_1.default.equal(safeImageUrl("/templates/other.webp"), "");
    // A sample headshot is not the user's photo: switching to a no-photo template hides it.
    const switched = applyPresetStructure((0, shared_1.buildTemplateContent)("steady-form"), P["strategy-clean"]);
    strict_1.default.equal(sec(switched, "header").settings.photo, false);
});
(0, node_test_1.default)("BUG-1294: photoUrl is only an uploaded image or a same-origin sample headshot", async () => {
    const { safePhotoUrl, photoUrlError } = await Promise.resolve().then(() => __importStar(require("./resumeSchema")));
    const webp = `data:image/webp;base64,${Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ").toString("base64")}`;
    strict_1.default.equal(safePhotoUrl("/templates/photos/steady-form.webp"), "/templates/photos/steady-form.webp");
    strict_1.default.equal(safePhotoUrl(webp), webp);
    for (const bad of [
        "https://evil.example/x.png",
        "http://localhost:4000/x.png",
        "/uploads/a.png",
        "/templates/photos/steady-form.png",
        "/templates/photos/../x.webp",
        "/templates/photos/Steady.webp",
        "//evil.example/templates/photos/x.webp",
        "data:image/svg+xml;base64,PHN2Zz4=",
        "javascript:alert(1)",
    ]) {
        strict_1.default.equal(safePhotoUrl(bad), "", bad);
        strict_1.default.ok(photoUrlError({ sections: [{ type: "header", photoUrl: bad }] }), bad);
    }
    strict_1.default.equal(photoUrlError({ sections: [{ type: "header", photoUrl: "" }] }), null);
    strict_1.default.equal(photoUrlError((0, shared_1.buildTemplateContent)("steady-form")), null);
    // Export never renders a refused URL even if one were stored.
    const c = (0, shared_1.buildTemplateContent)("steady-form");
    sec(c, "header").photoUrl = "https://evil.example/x.png";
    strict_1.default.equal((0, export_1.resumeToHtml)(c, (0, shared_1.buildTemplateDesign)("steady-form"), "R").includes("evil.example"), false);
});
(0, node_test_1.default)("BUG-1299: design values are validated (enums, ranges, hex colours)", async () => {
    const { designError } = await Promise.resolve().then(() => __importStar(require("./resumeSchema")));
    for (const id of Object.keys(shared_1.LANDING_PRESETS))
        strict_1.default.equal(designError((0, shared_1.buildTemplateDesign)(id)), null, id);
    strict_1.default.equal(designError(undefined), null);
    strict_1.default.equal(designError({ listColumns: null, unknownKey: "x" }), null);
    for (const [key, value] of [
        ["listColumns", 9],
        ["listColumns", 2.5],
        ["entryLayout", "nope"],
        ["density", "huge"],
        ["sectionHeadingStyle", "zzz"],
        ["headerStyle", "wild"],
        ["accentColor", "zzz"],
        ["inkColor", "red;background:url(x)"],
        ["pageMargins", 99],
        ["columnLayout", "triple"],
        ["fontFamily", "x</style>"],
    ]) {
        strict_1.default.match(String(designError({ [key]: value })), new RegExp(key), `${key}=${value}`);
    }
});
