"use strict";
/**
 * Free-plan section limit for PDF download. Kept byte-identical in
 * resume-builder-backend/src/shared and resume-builder-frontend/src/shared (parity test).
 *
 * Counting rules (CEO, Nov 27 2026):
 * - every section in the resume counts, filled or empty;
 * - the Header / Personal Info block never counts (counting starts at Summary);
 * - a repeated section id is counted once.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.SECTION_LIMIT_CODE = exports.DEFAULT_FREE_PDF_SECTION_LIMIT = void 0;
exports.countResumeSections = countResumeSections;
exports.effectiveSectionLimit = effectiveSectionLimit;
exports.sectionLimitBlocked = sectionLimitBlocked;
exports.sectionLimitMessage = sectionLimitMessage;
/** Default Free-plan limit (admin setting `freeLimits.maxSectionsForFreePdf`). */
exports.DEFAULT_FREE_PDF_SECTION_LIMIT = 4;
/** Error code sent with HTTP 402 when a PDF is blocked by the section limit. */
exports.SECTION_LIMIT_CODE = "SECTION_LIMIT";
/** Sections in a resume, excluding Header / Personal Info. Filled and empty sections both count. */
function countResumeSections(content) {
    if (!content || typeof content !== "object")
        return 0;
    const list = content.sections;
    if (!Array.isArray(list))
        return 0;
    const seen = new Set();
    let count = 0;
    for (const raw of list) {
        if (!raw || typeof raw !== "object")
            continue;
        const sec = raw;
        if (typeof sec.type !== "string" || !sec.type || sec.type === "header")
            continue;
        if (typeof sec.id === "string" && sec.id) {
            if (seen.has(sec.id))
                continue;
            seen.add(sec.id);
        }
        count += 1;
    }
    return count;
}
/** Effective limit: 0 = unlimited (Pro, Admin, limit switched off, or set to 0). */
function effectiveSectionLimit(plan, settings) {
    if (plan !== "free" || !settings.enabled)
        return 0;
    return Number.isFinite(settings.max) && settings.max > 0 ? Math.floor(settings.max) : 0;
}
/** True when a PDF download must be blocked (limit > 0 and the resume has more sections). */
function sectionLimitBlocked(count, limit) {
    return limit > 0 && count > limit;
}
/** The user-facing message for a blocked PDF download. */
function sectionLimitMessage(limit, count) {
    return `Your Free plan allows up to ${limit} section${limit === 1 ? "" : "s"} for PDF download. This resume has ${count} section${count === 1 ? "" : "s"}. Upgrade your plan to download.`;
}
