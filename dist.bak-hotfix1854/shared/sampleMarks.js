"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sampleLeaves = sampleLeaves;
exports.hasSampleMarks = hasSampleMarks;
exports.markSampleContent = markSampleContent;
exports.markNewEntries = markNewEntries;
exports.pruneSampleMarks = pruneSampleMarks;
exports.touchSampleValue = touchSampleValue;
exports.stripSampleFields = stripSampleFields;
exports.isEmptySection = isEmptySection;
exports.dropEmptySections = dropEmptySections;
/** Keys that are structure, not text (never marked, never stripped). */
const SKIP_KEYS = new Set([
    "type", "id", "settings", "layoutKey", "variant", "icon", "level", "style",
    "proficiency", "percent", "logoUrl", "photoUrl",
]);
function isRec(v) {
    return Boolean(v) && typeof v === "object" && !Array.isArray(v);
}
function segOf(child, index) {
    return isRec(child) && typeof child.id === "string" && child.id ? child.id : String(index);
}
function walk(node, path, out) {
    if (typeof node === "string") {
        if (node.trim())
            out.push({ path, value: node });
        return;
    }
    if (Array.isArray(node)) {
        node.forEach((child, i) => walk(child, `${path}/${segOf(child, i)}`, out));
        return;
    }
    if (isRec(node)) {
        for (const [k, v] of Object.entries(node))
            if (!SKIP_KEYS.has(k))
                walk(v, `${path}/${k}`, out);
    }
}
/** Every text leaf of the resume, keyed by a stable path (section id / key / item id ...). */
function sampleLeaves(content) {
    const out = [];
    const sections = isRec(content) && Array.isArray(content.sections) ? content.sections : [];
    for (const section of sections) {
        if (!isRec(section) || typeof section.id !== "string")
            continue;
        for (const [k, v] of Object.entries(section)) {
            if (SKIP_KEYS.has(k))
                continue;
            // A section heading ("EXPERIENCE") is structure; the header's title is the job title.
            if (k === "title" && section.type !== "header")
                continue;
            walk(v, `${section.id}/${k}`, out);
        }
    }
    return out;
}
function hasSampleMarks(content) {
    return isRec(content) && isRec(content.sampleFields);
}
/** Mark every text field of freshly created sample content as untouched sample. */
function markSampleContent(content) {
    const sampleFields = {};
    for (const leaf of sampleLeaves(content))
        sampleFields[leaf.path] = leaf.value;
    return { ...content, sampleFields };
}
/**
 * Mark the text of entries (or whole sections) that exist in `after` but not in `before`,
 * i.e. what the editor's "+ entry" / "+ section" buttons just created. No-op for old resumes.
 */
function markNewEntries(before, after) {
    if (!hasSampleMarks(after))
        return after;
    const old = new Set(sampleLeaves(before).map((l) => l.path.split("/").slice(0, 3).join("/")));
    const oldSections = new Set((before.sections || []).map((s) => s.id));
    const marks = { ...after.sampleFields };
    let changed = false;
    for (const leaf of sampleLeaves(after)) {
        const parts = leaf.path.split("/");
        const isNewSection = !oldSections.has(parts[0]);
        const entryKey = parts.slice(0, 3).join("/");
        const isNewEntry = parts.length > 3 && !old.has(entryKey) && !beforeHasEntry(before, parts);
        if ((isNewSection || isNewEntry) && !(leaf.path in marks)) {
            marks[leaf.path] = leaf.value;
            changed = true;
        }
    }
    return changed ? { ...after, sampleFields: marks } : after;
}
function beforeHasEntry(before, parts) {
    const section = (before.sections || []).find((s) => s.id === parts[0]);
    const list = section?.[parts[1]];
    return Array.isArray(list) && list.some((item, i) => segOf(item, i) === parts[2]);
}
/** Drop marks whose field no longer holds the sample value (the user edited it). */
function pruneSampleMarks(content) {
    if (!hasSampleMarks(content))
        return content;
    const current = new Map(sampleLeaves(content).map((l) => [l.path, l.value]));
    const marks = {};
    let changed = false;
    for (const [path, value] of Object.entries(content.sampleFields)) {
        if (current.get(path) === value)
            marks[path] = value;
        else
            changed = true;
    }
    return changed ? { ...content, sampleFields: marks } : content;
}
/** Drop marks for fields under `scope` (a path prefix) that currently hold `value`. */
function touchSampleValue(content, value, scope = "") {
    if (!hasSampleMarks(content))
        return content;
    const marks = {};
    let changed = false;
    for (const [path, mark] of Object.entries(content.sampleFields)) {
        const inScope = !scope || path.startsWith(`${scope}/`) || path.includes(`/${scope}/`);
        if (inScope && mark === value)
            changed = true;
        else
            marks[path] = mark;
    }
    return changed ? { ...content, sampleFields: marks } : content;
}
function hasText(node) {
    if (typeof node === "string")
        return Boolean(node.replace(/<[^>]+>/g, "").replace(/&nbsp;/gi, " ").trim());
    if (Array.isArray(node))
        return node.some(hasText);
    if (isRec(node))
        return Object.entries(node).some(([k, v]) => !SKIP_KEYS.has(k) && hasText(v));
    return false;
}
function stripNode(node, path, marks) {
    if (typeof node === "string")
        return marks[path] === node ? "" : node;
    if (Array.isArray(node)) {
        const mapped = node.map((child, i) => stripNode(child, `${path}/${segOf(child, i)}`, marks));
        // Bullet / skill / tag lists lose blanked strings; entry lists lose entries with no text left.
        return mapped.filter((child, i) => {
            if (typeof child === "string")
                return typeof node[i] !== "string" || child !== "" || node[i] === "";
            if (isRec(child) && isRec(node[i]) && hasText(node[i]))
                return hasText(child);
            return true;
        });
    }
    if (isRec(node)) {
        const out = {};
        for (const [k, v] of Object.entries(node))
            out[k] = SKIP_KEYS.has(k) ? v : stripNode(v, `${path}/${k}`, marks);
        return out;
    }
    return node;
}
/** Export copy: every field still holding its untouched sample value becomes empty. */
function stripSampleFields(content) {
    if (!hasSampleMarks(content))
        return content;
    const marks = content.sampleFields;
    const sections = content.sections.map((section) => {
        const s = section;
        const out = {};
        for (const [k, v] of Object.entries(s)) {
            const keep = SKIP_KEYS.has(k) || (k === "title" && s.type !== "header");
            out[k] = keep ? v : stripNode(v, `${s.id}/${k}`, marks);
        }
        return out;
    });
    return { ...content, sections };
}
/** True when a body section has no text left (its heading alone is not content). */
function isEmptySection(section) {
    if (!isRec(section) || section.type === "header")
        return false;
    return !Object.entries(section).some(([k, v]) => !SKIP_KEYS.has(k) && k !== "title" && hasText(v));
}
/** Export copy without empty sections, so TXT/DOCX/PDF never print a lone heading. */
function dropEmptySections(content) {
    if (!Array.isArray(content.sections))
        return content;
    const empty = new Set(content.sections.filter(isEmptySection).map((s) => s.id));
    if (!empty.size)
        return content;
    return {
        ...content,
        sections: content.sections.filter((s) => !empty.has(s.id)),
        leftColumnIds: (content.leftColumnIds || []).filter((id) => !empty.has(id)),
        rightColumnIds: (content.rightColumnIds || []).filter((id) => !empty.has(id)),
    };
}
