"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.redactPublicContent = redactPublicContent;
const HIDDEN_WHEN_OFF = [
    ["phone", ["phone"]],
    ["email", ["email"]],
    ["location", ["location"]],
    ["link", ["linkedin", "linkedinHref", "website", "github"]],
    ["extraLink", ["extraLink", "extraLinkHref"]],
    ["extraField", ["extraField"]],
    ["dateOfBirth", ["dateOfBirth"]],
    ["nationality", ["nationality"]],
];
function blank(value) {
    return String(value ?? "")
        .replace(/<[^>]+>/g, "")
        .replace(/&nbsp;/gi, " ")
        .trim() === "";
}
/** Public share payload: drop fields the owner hid, and drop empty contact values. */
function redactPublicContent(content) {
    if (!content || typeof content !== "object")
        return content;
    const copy = structuredClone(content);
    for (const section of copy.sections || []) {
        if (section.type !== "header" || !section.contact)
            continue;
        const settings = section.settings || {};
        const offUnlessEnabled = new Set(["extraLink", "extraField", "dateOfBirth", "nationality"]);
        for (const [flag, keys] of HIDDEN_WHEN_OFF) {
            const shown = offUnlessEnabled.has(flag) ? settings[flag] === true : settings[flag] !== false;
            if (!shown) {
                for (const key of keys)
                    delete section.contact[key];
            }
        }
        for (const key of Object.keys(section.contact)) {
            if (blank(section.contact[key]))
                delete section.contact[key];
        }
    }
    return copy;
}
