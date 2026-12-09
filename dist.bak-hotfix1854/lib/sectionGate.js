"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.sectionLimitDecision = sectionLimitDecision;
const sectionLimit_1 = require("../shared/sectionLimit");
/**
 * Free-plan section limit for PDF download. Returns the 402 body when the download must be
 * blocked, else null. Pro and Admin accounts are never blocked; the limit is off when the admin
 * switched it off or set it to 0.
 */
function sectionLimitDecision(plan, freeLimits, content) {
    const limit = (0, sectionLimit_1.effectiveSectionLimit)(plan, { enabled: freeLimits.enforceFreeSectionLimit, max: freeLimits.maxSectionsForFreePdf });
    if (!limit)
        return null;
    const count = (0, sectionLimit_1.countResumeSections)(content);
    if (!(0, sectionLimit_1.sectionLimitBlocked)(count, limit))
        return null;
    return { error: sectionLimit_1.SECTION_LIMIT_CODE, code: sectionLimit_1.SECTION_LIMIT_CODE, message: (0, sectionLimit_1.sectionLimitMessage)(limit, count), limit, count };
}
