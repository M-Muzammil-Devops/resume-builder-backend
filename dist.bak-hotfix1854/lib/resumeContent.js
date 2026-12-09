"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.cleanResumeValue = cleanResumeValue;
exports.storedResumeContent = storedResumeContent;
exports.storedResumeDesign = storedResumeDesign;
const sanitizeHtml_1 = require("./sanitizeHtml");
const layout_1 = require("../shared/layout");
const safeLink_1 = require("./safeLink");
const resumeSchema_1 = require("./resumeSchema");
const SAMPLE = new Set([
    "your name",
    "role title",
    "senior role title",
    "junior role title",
    "previous company",
    "industry certificate",
    "award name",
    "describe your custom entry",
    "describe your custom entry.",
    "your skill",
    "company name",
    "your role | specialty | focus area",
    "company description",
    // BUG-027: sample contact/education/cert copy is not data.
    "hello@email.com",
    "+1-(234)-555-1234",
    "city, country",
    "university name",
    "issuing organization",
]);
function plain(value) {
    return value
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " ")
        .trim()
        .toLowerCase();
}
function limitFor(key) {
    if (key === "content" || key === "description" || key === "quote")
        return 2000;
    if (key === "fullName" || key === "title" || key === "email" || key === "name")
        return 200;
    return 1000;
}
/** Drop stored sample text and cap field length. Sample copy stays a placeholder, not data. */
function cleanResumeValue(value, key = null) {
    if (typeof value === "string") {
        if (key === "photoUrl")
            return (0, resumeSchema_1.safePhotoUrl)(value);
        if (key && resumeSchema_1.IMAGE_KEYS.has(key))
            return (0, resumeSchema_1.safeImageUrl)(value);
        // BUG-1240: no save-time blanking by value; sample copy is dropped only at export time.
        if (key && safeLink_1.HREF_KEY.test(key))
            return (0, safeLink_1.safeHrefValue)(value);
        const text = key && safeLink_1.LINK_LABEL_KEYS.has(key) ? String((0, safeLink_1.safeLinkLabel)(value)) : value;
        const limit = limitFor(key);
        return text.length > limit ? text.slice(0, limit) : text;
    }
    if (Array.isArray(value))
        return value.map((item) => cleanResumeValue(item, null));
    if (value && typeof value === "object") {
        const out = {};
        for (const [childKey, child] of Object.entries(value)) {
            out[childKey] = cleanResumeValue(child, childKey);
        }
        return out;
    }
    return value;
}
/**
 * BUG-400: the header link target follows the link text the user typed. When the visible
 * text is a URL ("linkedin.com/in/x"), the stored href is that URL, never a stale default.
 */
function syncHeaderLinks(content) {
    const sections = content?.sections;
    if (!Array.isArray(sections))
        return content;
    for (const section of sections) {
        if (!section || typeof section !== "object")
            continue;
        const s = section;
        if (s.type !== "header" || !s.contact || typeof s.contact !== "object")
            continue;
        for (const [labelKey, hrefKey] of [
            ["linkedin", "linkedinHref"],
            ["extraLink", "extraLinkHref"],
        ]) {
            const raw = s.contact[labelKey];
            const label = typeof raw === "string" ? raw.replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").trim() : "";
            if (label && (0, safeLink_1.looksLikeUrl)(label)) {
                const href = (0, safeLink_1.safeHrefValue)(label);
                if (href)
                    s.contact[hrefKey] = href;
            }
            else if (!label && hrefKey in s.contact) {
                s.contact[hrefKey] = "";
            }
        }
    }
    return content;
}
/**
 * BUG-1240b: sample-provenance marks (path -> sample value). Each value is cleaned exactly like the
 * field it describes, so an untouched field still equals its mark after saving.
 */
function storedSampleMarks(value) {
    const raw = value && typeof value === "object" ? value.sampleFields : undefined;
    if (!raw || typeof raw !== "object" || Array.isArray(raw))
        return null;
    const out = {};
    let count = 0;
    for (const [path, mark] of Object.entries(raw)) {
        if (typeof mark !== "string" || path.length > 300 || count >= 2000)
            continue;
        const key = path.split("/").pop() || null;
        out[path] = String(cleanResumeValue((0, sanitizeHtml_1.sanitizeValue)(mark), key));
        count++;
    }
    return out;
}
/** Editor Rearrange: ids of sections that exist in this resume, plain ids only, at most 50. */
function storedHiddenIds(raw, content) {
    if (!raw || typeof raw !== "object" || !content)
        return null;
    const ids = raw.hiddenSectionIds;
    if (!Array.isArray(ids))
        return null;
    const known = new Set((Array.isArray(content.sections) ? content.sections : [])
        .map((s) => (s && typeof s === "object" ? String(s.id ?? "") : ""))
        .filter((id) => id && id !== "header"));
    const out = [];
    for (const id of ids) {
        if (typeof id !== "string" || !/^[\w-]{1,64}$/.test(id) || !known.has(id) || out.includes(id))
            continue;
        out.push(id);
        if (out.length >= 50)
            break;
    }
    return out;
}
/** BUG-402: every write path (PUT/POST resume, POST export) stores content through this. */
function storedResumeContent(value) {
    const marks = storedSampleMarks(value);
    const content = syncHeaderLinks(cleanResumeValue((0, sanitizeHtml_1.sanitizeValue)((0, resumeSchema_1.pruneResumeContent)(value))));
    if (marks && content && typeof content === "object")
        content.sampleFields = marks;
    const hidden = storedHiddenIds(value, content);
    if (hidden && content && typeof content === "object")
        content.hiddenSectionIds = hidden;
    return content;
}
/** Design holds colours/font names only; strip any markup so it can never break out of CSS/HTML. */
function storedResumeDesign(value) {
    const design = (0, sanitizeHtml_1.sanitizeValue)((0, resumeSchema_1.pruneResumeDesign)(value));
    // BUG-704: "Letter" / "letter" are stored as the canonical "US Letter".
    if (design && typeof design === "object" && "pageSize" in design)
        design.pageSize = (0, layout_1.normalizePageSize)(design.pageSize);
    return design;
}
