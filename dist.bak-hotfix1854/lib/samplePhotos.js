"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAMPLE_PHOTO_IDS = void 0;
exports.isKnownSamplePhoto = isKnownSamplePhoto;
const photoSlot_1 = require("../shared/photoSlot");
/**
 * BUG-1300: the only sample headshots that exist (frontend public/templates/photos/<id>.webp).
 * A drift test compares this list with the files on disk, so adding a photo means adding its id here.
 */
exports.SAMPLE_PHOTO_IDS = ["steady-form", "marketing-cyan", "executive-navy", "saffron-line"];
/** True only for /templates/photos/<id>.webp where <id> is a real sample photo. */
function isKnownSamplePhoto(url) {
    if (typeof url !== "string")
        return false;
    const value = url.trim();
    if (!photoSlot_1.SAMPLE_PHOTO_PATTERN.test(value))
        return false;
    const id = value.slice("/templates/photos/".length, -".webp".length);
    return exports.SAMPLE_PHOTO_IDS.includes(id);
}
