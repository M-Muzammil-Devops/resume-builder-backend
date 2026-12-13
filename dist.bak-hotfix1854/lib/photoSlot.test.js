"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const shared_1 = require("../shared");
const export_1 = require("../routes/export");
// BUG-1294: a user photo is an uploaded data URL (WebP bytes), never an external or /uploads path.
const PHOTO = `data:image/webp;base64,${Buffer.from("RIFF\u0000\u0000\u0000\u0000WEBPVP8 ").toString("base64")}`;
const slots = (html) => (html.match(/class="rb-photo-slot/g) || []).length;
const header = (c) => c.sections.find((s) => s.type === "header");
(0, node_test_1.default)("initials: two letters max, markup ignored", () => {
    strict_1.default.equal((0, shared_1.initialsOf)("Marcus Miller"), "MM");
    strict_1.default.equal((0, shared_1.initialsOf)("<b>Ana</b> de la Cruz"), "AC");
    strict_1.default.equal((0, shared_1.initialsOf)("Cher"), "C");
    strict_1.default.equal((0, shared_1.initialsOf)(""), "");
});
(0, node_test_1.default)("one slot: photo beats monogram beats placeholder; the toggle hides it", () => {
    const base = { photoOn: true, monogram: true, fullName: "Marcus Miller", photoPosition: "left" };
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ ...base, photoUrl: PHOTO }).kind, "photo");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)(base).kind, "monogram");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ ...base, monogram: false, editing: true }).kind, "placeholder");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ ...base, monogram: false, editing: false }).kind, "none");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ ...base, photoOn: false, photoUrl: PHOTO }).kind, "none");
});
(0, node_test_1.default)("slot side and shape follow the template and Photo Style", () => {
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true, photoPosition: "right" }).position, "right");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true, photoPosition: "left" }).position, "left");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true }).position, "left", "no position -> left of the name");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true, headerStyle: "centered", photoPosition: "right" }).position, "top");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true, photoStyle: "circle" }).radius, "50%");
    strict_1.default.equal((0, shared_1.resolvePhotoSlot)({ photoOn: true, photoStyle: "square" }).radius, "6px");
    const portrait = (0, shared_1.resolvePhotoSlot)({ photoOn: true, photoStyle: "portrait" });
    strict_1.default.ok(portrait.height > portrait.width);
});
(0, node_test_1.default)("monogram initials fit on one line inside the square", () => {
    const s = (0, shared_1.resolvePhotoSlot)({ photoOn: true, monogram: true, fullName: "Marcus Miller", photoStyle: "square" });
    // Bold capitals are at most ~0.8em wide each.
    strict_1.default.ok(s.initialsFontSize * 0.8 * s.initials.length + 8 <= s.width, `${s.initialsFontSize}px x2 in ${s.width}px`);
});
(0, node_test_1.default)("Emerald: the initials square is the photo slot (on by default, no duplicate box)", () => {
    const c = (0, shared_1.buildTemplateContent)("emerald-numbered");
    const d = (0, shared_1.buildTemplateDesign)("emerald-numbered");
    strict_1.default.equal(header(c).settings.photo, true);
    const noPhoto = (0, export_1.resumeToHtml)(c, d, "R", "numbered");
    strict_1.default.equal(slots(noPhoto), 1);
    strict_1.default.match(noPhoto, /rb-mono" data-initials="[A-Z]{2}"/);
    strict_1.default.doesNotMatch((0, export_1.htmlToPlain)(noPhoto), /^\s*[A-Z]{2}\s*$/m, "initials never leak into TXT");
    header(c).photoUrl = PHOTO;
    const withPhoto = (0, export_1.resumeToHtml)(c, d, "R", "numbered");
    strict_1.default.equal(slots(withPhoto), 1, "photo replaces the monogram in the same slot");
    strict_1.default.doesNotMatch(withPhoto, /data-initials="/);
    strict_1.default.ok(withPhoto.indexOf(PHOTO) < withPhoto.indexOf("<h1"), "photo stays left of the name");
});
(0, node_test_1.default)("every landing template renders exactly one slot on its own side once a photo exists", () => {
    for (const [id, preset] of Object.entries(shared_1.LANDING_PRESETS)) {
        const c = (0, shared_1.buildTemplateContent)(id);
        const d = (0, shared_1.buildTemplateDesign)(id);
        header(c).photoUrl = PHOTO;
        header(c).settings = { ...header(c).settings, photo: true };
        const html = (0, export_1.resumeToHtml)(c, d, "R", preset.layoutKey);
        strict_1.default.equal(slots(html), 1, `${id}: one slot`);
        const photoAt = html.indexOf(PHOTO);
        const nameAt = html.indexOf("<h1");
        if (d.headerStyle === "centered")
            strict_1.default.ok(photoAt < nameAt, `${id}: centred photo above the name`);
        else if ((d.photoPosition || "left") === "right")
            strict_1.default.ok(photoAt > nameAt, `${id}: photo right of the name`);
        else
            strict_1.default.ok(photoAt < nameAt, `${id}: photo left of the name`);
    }
});
(0, node_test_1.default)("unsafe photo URLs never render", () => {
    const c = (0, shared_1.buildTemplateContent)("steady-form");
    header(c).photoUrl = "javascript:alert(1)";
    header(c).settings = { ...header(c).settings, photo: true };
    const html = (0, export_1.resumeToHtml)(c, (0, shared_1.buildTemplateDesign)("steady-form"), "R", "high-performer");
    strict_1.default.doesNotMatch(html, /javascript:/);
    strict_1.default.equal(slots(html), 0);
});
(0, node_test_1.default)("template switch keeps an uploaded photo in the new template's slot", () => {
    const c = (0, shared_1.buildTemplateContent)("steady-form");
    header(c).photoUrl = PHOTO;
    for (const [id, preset] of Object.entries(shared_1.LANDING_PRESETS)) {
        const next = (0, shared_1.applyPresetStructure)(structuredClone(c), preset);
        const h = header(next);
        strict_1.default.equal(h.photoUrl, PHOTO, `${id}: photo kept`);
        if (preset.headerStyle === "centered")
            strict_1.default.equal(h.settings.photo, false, `${id}: centred header is text-only`);
        else
            strict_1.default.equal(h.settings.photo, true, `${id}: photo still shown`);
    }
});
