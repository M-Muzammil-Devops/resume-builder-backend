"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SAMPLE_PHOTO_PATTERN = exports.SAMPLE_PHOTO_PREFIX = void 0;
exports.initialsOf = initialsOf;
exports.photoRadius = photoRadius;
exports.isSamplePhoto = isSamplePhoto;
exports.resolvePhotoSlot = resolvePhotoSlot;
/** "Marcus Miller" -> "MM"; markup and extra words ignored; at most two letters. */
function initialsOf(fullName) {
    const words = String(fullName || "")
        .replace(/<[^>]+>/g, " ")
        .replace(/&nbsp;/gi, " ")
        .split(/\s+/)
        .filter((w) => /[\p{L}\p{N}]/u.test(w));
    const letters = words.length > 1 ? [words[0], words[words.length - 1]] : words;
    return letters.map((w) => (w.match(/[\p{L}\p{N}]/u)?.[0] || "").toUpperCase()).join("");
}
function photoRadius(style) {
    switch (style) {
        case "square":
        case "portrait":
            return "6px";
        case "rounded":
            return "16px";
        case "rounded-portrait":
            return "12px";
        default:
            return "50%";
    }
}
/** Same-origin sample headshots that ship with landing templates (public/templates/photos). */
exports.SAMPLE_PHOTO_PREFIX = "/templates/photos/";
exports.SAMPLE_PHOTO_PATTERN = /^\/templates\/photos\/[a-z0-9]+(?:-[a-z0-9]+)*\.webp$/;
/** True for a template's sample headshot (not a photo the user uploaded). */
function isSamplePhoto(url) {
    return typeof url === "string" && exports.SAMPLE_PHOTO_PATTERN.test(url.trim());
}
function resolvePhotoSlot(input) {
    const style = input.photoStyle || "circle";
    const portrait = style === "portrait" || style === "rounded-portrait";
    const monogram = Boolean(input.monogram);
    const width = portrait ? (monogram ? 60 : 78) : monogram ? 72 : 88;
    const height = portrait ? (monogram ? 80 : 104) : width;
    const initials = initialsOf(input.fullName);
    const position = input.headerStyle === "centered" ? "top" : input.photoPosition === "right" ? "right" : input.photoPosition === "left" ? "left" : "left";
    const url = typeof input.photoUrl === "string" ? input.photoUrl.trim() : "";
    let kind = "none";
    if (input.photoOn) {
        if (url)
            kind = "photo";
        else if (monogram && initials)
            kind = "monogram";
        else if (input.editing)
            kind = "placeholder";
    }
    // Two letters take ~1.3em with a little tracking: keep them well inside the slot.
    const initialsFontSize = Math.round(Math.min(width, height) * (initials.length > 1 ? 0.36 : 0.46));
    return { kind, position, width, height, radius: photoRadius(style), initials, initialsFontSize };
}
