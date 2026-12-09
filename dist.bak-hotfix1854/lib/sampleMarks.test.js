"use strict";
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
function freshStored() {
    return (0, resumeContent_1.storedResumeContent)((0, shared_1.createSampleDevopsResume)().content);
}
(0, node_test_1.default)("BUG-1240b new resumes carry sample marks that survive the save sanitiser", () => {
    const c = freshStored();
    strict_1.default.ok(c.sampleFields && Object.keys(c.sampleFields).length > 10);
    strict_1.default.equal(c.sampleFields["education/items/ed1/school"], "University Name");
});
(0, node_test_1.default)("BUG-1240b untouched sample fields, sample dates and Remote never reach the export", () => {
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(freshStored()), {}, "Untitled Resume"));
    for (const bad of ["University Name", "hello@email.com", "Company Name", "Bachelor of Science", "Remote", "2021-01", "Present", "linkedin.com", "PROJECTS", "SKILLS", "EXPERIENCE", "EDUCATION"]) {
        strict_1.default.equal(text.includes(bad), false, `${bad} leaked: ${text}`);
    }
});
(0, node_test_1.default)("BUG-1240b a typed value equal to a sample string is kept once the field was edited", () => {
    let c = freshStored();
    const edu = sec(c, "education");
    const ed = edu.items[0];
    // the user first clears the field (the editor prunes on every change), then types the sample text
    ed.school = "";
    c = (0, shared_1.pruneSampleMarks)(c);
    ed.school = "University Name";
    const hdr = sec(c, "header");
    hdr.contact.email = "x";
    c = (0, shared_1.pruneSampleMarks)(c);
    hdr.contact.email = "hello@email.com";
    c = (0, resumeContent_1.storedResumeContent)(c);
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(c), {}, "R"));
    strict_1.default.match(text, /University Name/);
    strict_1.default.match(text, /hello@email\.com/);
    strict_1.default.match(text, /EDUCATION/);
    strict_1.default.equal(text.includes("Bachelor of Science"), false);
});
(0, node_test_1.default)("BUG-1240b re-typing the identical sample value clears its mark (touch)", () => {
    const c = (0, shared_1.touchSampleValue)(freshStored(), "University Name", "ed1");
    strict_1.default.equal(c.sampleFields["education/items/ed1/school"], undefined);
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(c), {}, "R"));
    strict_1.default.match(text, /University Name/);
});
(0, node_test_1.default)("BUG-1240b entries added in the editor are marked as sample", () => {
    const before = freshStored();
    const after = structuredClone(before);
    sec(after, "experience").items.push({ id: "exp-new", title: "Title", company: "Company Name", startDate: "", endDate: "", location: "", bullets: ["Highlight"] });
    const marked = (0, shared_1.markNewEntries)(before, after);
    strict_1.default.equal(marked.sampleFields["experience/items/exp-new/company"], "Company Name");
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(marked), {}, "R"));
    strict_1.default.equal(text.includes("Company Name"), false);
});
(0, node_test_1.default)("BUG-1240b old resumes without marks keep the value-based scrub", () => {
    const legacy = structuredClone((0, shared_1.createSampleDevopsResume)().content);
    delete legacy.sampleFields;
    const text = (0, export_1.htmlToPlain)((0, export_1.resumeToHtml)((0, sampleText_1.scrubSampleText)(legacy), {}, "R"));
    strict_1.default.equal(text.includes("University Name"), false);
    strict_1.default.equal(text.includes("hello@email.com"), false);
    strict_1.default.equal(text.includes("PROJECTS"), false, text);
});
