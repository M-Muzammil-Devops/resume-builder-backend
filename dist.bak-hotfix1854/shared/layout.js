"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SIDE_COLUMN_TYPES = void 0;
exports.isLetterPage = isLetterPage;
exports.normalizePageSize = normalizePageSize;
exports.resolveColumns = resolveColumns;
exports.isSingleColumnLayout = isSingleColumnLayout;
exports.splitIntoTwoColumns = splitIntoTwoColumns;
/** BUG-704: "US Letter", "Letter" and "letter" all mean US Letter; anything else is A4. */
function isLetterPage(size) {
    return typeof size === "string" && /^(us[\s-]*)?letter$/i.test(size.trim());
}
function normalizePageSize(size) {
    return isLetterPage(size) ? "US Letter" : "A4";
}
/**
 * BUG-1280: a section that exists in the resume but in neither column list still renders.
 * Orphans are appended (in document order) to the main column: the right column for
 * "wide-right" layouts, otherwise the left (single column layouts read left then right).
 */
function resolveColumns(content, columnLayout) {
    const sections = Array.isArray(content.sections) ? content.sections : [];
    const known = new Set(sections.filter((s) => s && s.type !== "header").map((s) => String(s.id)));
    // Hidden sections (editor Rearrange) are never placed in any export.
    const seen = new Set(Array.isArray(content.hiddenSectionIds) ? content.hiddenSectionIds.map(String) : []);
    const keep = (ids) => (Array.isArray(ids) ? ids : []).map(String).filter((id) => {
        if (!known.has(id) || seen.has(id))
            return false;
        seen.add(id);
        return true;
    });
    const left = keep(content.leftColumnIds);
    const right = keep(content.rightColumnIds);
    const orphans = sections
        .filter((s) => s && s.type !== "header" && !seen.has(String(s.id)))
        .map((s) => String(s.id));
    if (columnLayout === "wide-right" && right.length)
        right.push(...orphans);
    else
        left.push(...orphans);
    return { left, right };
}
/**
 * One rule for "is this resume one column?" — canvas, PDF (print view), share page, preview and
 * HTML/TXT export all use it so the Rearrange modal always matches the output.
 * A two-column layout with nothing in the side column also reads (and renders) as one column.
 */
function isSingleColumnLayout(layoutKey, columnLayout, rightCount) {
    return columnLayout === "single" || layoutKey === "single-column" || rightCount === 0;
}
/** Section types that usually live in a side column when a resume switches to two columns. */
exports.SIDE_COLUMN_TYPES = [
    "skills",
    "education",
    "languages",
    "certifications",
    "achievements",
    "awards",
    "interests",
    "strengths",
    "references",
];
/**
 * Split a one-column reading order into two columns: sections listed in `preferRight` (by id or
 * type) go right; without a usable preference the common side-column types do. Relative order is
 * kept and the main column never ends up empty.
 */
function splitIntoTwoColumns(content, preferRight = []) {
    const cols = resolveColumns(content, "single");
    const order = [...cols.left, ...cols.right];
    const typeOf = new Map((content.sections || []).map((s) => [String(s.id), String(s.type)]));
    const pick = (keys) => {
        const set = new Set(keys);
        return order.filter((id) => set.has(id) || set.has(typeOf.get(id) || ""));
    };
    let right = pick(preferRight);
    if (!right.length || right.length === order.length)
        right = pick(exports.SIDE_COLUMN_TYPES);
    if (right.length === order.length)
        right = right.slice(Math.ceil(right.length / 2));
    const rightSet = new Set(right);
    return { left: order.filter((id) => !rightSet.has(id)), right };
}
