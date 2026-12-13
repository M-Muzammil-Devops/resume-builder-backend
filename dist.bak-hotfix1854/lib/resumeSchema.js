"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.designSchema = exports.DESIGN_BACKGROUNDS = exports.HEADER_LIMITS = exports.MAX_IMAGE_BYTES = exports.MAX_FIELD_CHARS = exports.IMAGE_KEYS = void 0;
exports.pruneResumeContent = pruneResumeContent;
exports.pruneResumeDesign = pruneResumeDesign;
exports.isPrivateHost = isPrivateHost;
exports.safeImageUrl = safeImageUrl;
exports.oversizedHeaderField = oversizedHeaderField;
exports.oversizedField = oversizedField;
exports.safePhotoUrl = safePhotoUrl;
exports.photoUrlError = photoUrlError;
exports.designError = designError;
const zod_1 = require("zod");
const uploads_1 = require("./uploads");
const layout_1 = require("../shared/layout");
const samplePhotos_1 = require("./samplePhotos");
/**
 * BUG-1401 / BUG-1402: server-side shape and size rules for stored resume data.
 * Keys follow shared/types.ts (and what the editor actually stores); anything else is dropped.
 */
const CONTENT_KEYS = new Set(["sections", "leftColumnIds", "rightColumnIds"]);
const COMMON_SECTION_KEYS = ["id", "type", "title", "settings"];
const SECTION_KEYS = {
    header: ["fullName", "contact", "photoUrl"],
    summary: ["content"],
    philosophy: ["quote", "author"],
    skills: ["categories"],
};
const ITEM_KEYS = {
    experience: ["id", "title", "company", "startDate", "endDate", "location", "bullets", "link", "description", "logoUrl", "projects"],
    projects: ["id", "name", "description", "technologies", "link", "startDate", "endDate", "location"],
    achievements: ["id", "text", "title", "description", "icon"],
    strengths: ["id", "text", "title", "description", "icon"],
    certifications: ["id", "name", "issuer", "date", "url"],
    education: ["id", "degree", "school", "startDate", "endDate", "location", "gpa", "logoUrl", "bullets"],
    languages: ["id", "name", "level", "proficiency"],
    volunteering: ["id", "role", "organization", "startDate", "endDate", "location", "description"],
    interests: ["id", "title", "description"],
    awards: ["id", "name", "issuer", "date", "icon"],
    references: ["id", "name", "email", "phone"],
    custom: ["id", "title", "subtitle", "date", "startDate", "endDate", "location", "description", "link"],
    online: ["id", "platform", "username", "url", "icon"],
    industryExpertise: ["id", "name", "level"],
    myTime: ["id", "label", "percent"],
};
const CATEGORY_KEYS = ["id", "name", "skills"];
const PROJECT_ROW_KEYS = ["id", "name", "description"];
const CONTACT_KEYS = [
    "phone", "email", "linkedin", "location", "website", "github", "extraLink", "extraField",
    "dateOfBirth", "nationality", "linkedinHref", "extraLinkHref",
];
const HEADER_SETTINGS_KEYS = [
    "title", "phone", "link", "email", "location", "extraLink", "extraField", "dateOfBirth",
    "nationality", "uppercaseName", "photo", "photoStyle", "photoAccent",
];
const SECTION_SETTINGS_KEYS = [
    "title", "subtitle", "location", "datePeriod", "bullets", "description", "gpa", "link", "logo",
    "institution", "groupName", "icons", "username", "uppercaseTitles", "skillsLayout", "skillBorder",
    "languageSliderStyle",
];
const DESIGN_KEYS = [
    "accentColor", "inkColor", "fontFamily", "fontSize", "lineHeight", "pageMargins", "sectionSpacing",
    "columnLayout", "background", "showBranding", "pageSize", "headerStyle", "photoPosition",
    "titlePlacement", "sectionHeadingStyle", "contactLayout", "entryLayout", "headerMonogram", "listColumns", "density",
    "marginXIn", "marginYIn", "headerAlign", "dateAlign", "locationAlign", "skillsArrangement", "lookId",
];
/** Keys whose value is an image source, validated by safeImageUrl instead of the text rules. */
exports.IMAGE_KEYS = new Set(["photoUrl", "logoUrl"]);
/** Longest accepted text field, in characters (BUG-1402). Image data URLs have their own cap. */
exports.MAX_FIELD_CHARS = 10_000;
/** Largest accepted inline image (decoded bytes). */
exports.MAX_IMAGE_BYTES = 2 * 1024 * 1024;
function isRecord(value) {
    return Boolean(value) && typeof value === "object" && !Array.isArray(value);
}
function pick(value, keys) {
    if (!isRecord(value))
        return value;
    const out = {};
    for (const key of keys)
        if (key in value)
            out[key] = value[key];
    return out;
}
function pickItems(items, keys, child) {
    if (!Array.isArray(items))
        return items;
    return items.map((item) => {
        if (!isRecord(item) || !keys)
            return item;
        const out = pick(item, keys);
        child?.(out);
        return out;
    });
}
function pruneSection(section) {
    if (!isRecord(section))
        return section;
    const type = typeof section.type === "string" ? section.type : "";
    const extra = SECTION_KEYS[type] ?? (type in ITEM_KEYS ? ["items"] : ["items", "content"]);
    const out = pick(section, [...COMMON_SECTION_KEYS, ...extra]);
    if ("settings" in out)
        out.settings = pick(out.settings, type === "header" ? HEADER_SETTINGS_KEYS : SECTION_SETTINGS_KEYS);
    if (type === "header" && "contact" in out)
        out.contact = pick(out.contact, CONTACT_KEYS);
    if (type === "skills" && "categories" in out)
        out.categories = pickItems(out.categories, CATEGORY_KEYS);
    if ("items" in out) {
        out.items = pickItems(out.items, ITEM_KEYS[type], (item) => {
            if (type === "experience" && "projects" in item)
                item.projects = pickItems(item.projects, PROJECT_ROW_KEYS);
        });
    }
    return out;
}
/** Drop keys the app does not know about (BUG-1401: photo/image/avatar extras and the like). */
function pruneResumeContent(value) {
    if (!isRecord(value))
        return value;
    const out = {};
    for (const key of CONTENT_KEYS)
        if (key in value)
            out[key] = value[key];
    if (Array.isArray(out.sections))
        out.sections = out.sections.map(pruneSection);
    return out;
}
function pruneResumeDesign(value) {
    return pick(value ?? {}, DESIGN_KEYS);
}
/** Hosts an image URL may never point at: loopback, private, link-local, local names. */
function isPrivateHost(hostname) {
    const host = hostname.toLowerCase().replace(/^\[|\]$/g, "").replace(/\.$/, "");
    if (!host || !host.includes(".") && !host.includes(":"))
        return true;
    if (host === "localhost" || /\.(localhost|local|internal|lan|home|corp)$/.test(host))
        return true;
    const v4 = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(host);
    if (v4) {
        const [a, b] = [Number(v4[1]), Number(v4[2])];
        return a === 0 || a === 10 || a === 127 || (a === 169 && b === 254) || (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) || (a === 100 && b >= 64 && b <= 127) || a >= 224;
    }
    if (host.includes(":")) {
        return host === "::" || host === "::1" || /^f[cd]/.test(host) || /^fe[89ab]/.test(host) || host.startsWith("::ffff:");
    }
    return false;
}
const DATA_IMAGE = /^data:image\/(png|jpe?g|webp);base64,([a-z0-9+/=\s]+)$/i;
/**
 * BUG-1401: an image source is kept only when it is
 *  - an inline PNG/JPEG/WebP data URL whose bytes really are that format (no SVG, no HTML), or
 *  - the app's own upload path (/uploads/...), or
 *  - an https URL to a public host that is not an SVG.
 * Anything else (javascript:, data:text/html, SVG, http, loopback/private hosts) becomes "".
 */
function safeImageUrl(raw) {
    if (typeof raw !== "string")
        return "";
    const value = raw.trim();
    if (!value)
        return "";
    const data = DATA_IMAGE.exec(value);
    if (data) {
        const b64 = data[2].replace(/\s+/g, "");
        if (Math.floor((b64.length * 3) / 4) > exports.MAX_IMAGE_BYTES)
            return "";
        const declared = data[1].toLowerCase() === "jpg" ? "jpeg" : data[1].toLowerCase();
        const kind = (0, uploads_1.fileKind)(Buffer.from(b64.slice(0, 64), "base64"));
        return kind === declared ? `data:image/${data[1].toLowerCase()};base64,${b64}` : "";
    }
    if (/^data:/i.test(value))
        return "";
    if (value.startsWith("/")) {
        if (/^\/uploads\/[\w\-/.]+$/.test(value) && !value.includes("..") && !/\.svgz?$/i.test(value))
            return value;
        // Landing templates' same-origin sample headshots (public/templates/photos).
        if ((0, samplePhotos_1.isKnownSamplePhoto)(value))
            return value;
        return "";
    }
    let url;
    try {
        url = new URL(value);
    }
    catch {
        return "";
    }
    if (url.protocol !== "https:" || url.username || url.password)
        return "";
    if (isPrivateHost(url.hostname))
        return "";
    if (/\.svgz?$/i.test(url.pathname))
        return "";
    return url.toString();
}
/** BUG-1402: header limits (the editor enforces the same maxLength). */
exports.HEADER_LIMITS = {
    fullName: 200, title: 200, email: 200, phone: 50, location: 200, linkedin: 200, extraLink: 200, extraField: 200,
};
/** First over-long header field as { path, max }, or null. Over-long is a 400, never truncated. */
function oversizedHeaderField(content) {
    if (!isRecord(content) || !Array.isArray(content.sections))
        return null;
    const sections = content.sections;
    for (let i = 0; i < sections.length; i++) {
        const s = sections[i];
        if (!isRecord(s) || s.type !== "header")
            continue;
        const base = `content.sections[${i}]`;
        for (const key of ["fullName", "title"]) {
            const v = s[key];
            if (typeof v === "string" && v.length > exports.HEADER_LIMITS[key])
                return { path: `${base}.${key}`, max: exports.HEADER_LIMITS[key] };
        }
        if (isRecord(s.contact)) {
            for (const [key, v] of Object.entries(s.contact)) {
                const max = exports.HEADER_LIMITS[key];
                if (max && typeof v === "string" && v.length > max)
                    return { path: `${base}.contact.${key}`, max };
            }
        }
    }
    return null;
}
/** First text field longer than the limit, as a readable path, or null (BUG-1402). */
function oversizedField(value, limit = exports.MAX_FIELD_CHARS, path = "content") {
    if (typeof value === "string")
        return value.length > limit ? path : null;
    if (Array.isArray(value)) {
        for (let i = 0; i < value.length; i++) {
            const hit = oversizedField(value[i], limit, `${path}[${i}]`);
            if (hit)
                return hit;
        }
        return null;
    }
    if (isRecord(value)) {
        for (const [key, child] of Object.entries(value)) {
            if (exports.IMAGE_KEYS.has(key))
                continue;
            const hit = oversizedField(child, limit, `${path}.${key}`);
            if (hit)
                return hit;
        }
    }
    return null;
}
/**
 * BUG-1294: a resume photo is either the user's own upload (an inline PNG/JPEG/WebP data URL whose
 * bytes really are that format) or one of the landing templates' same-origin sample headshots
 * (/templates/photos/<id>.webp). External URLs, /uploads paths and anything else are refused, so the
 * share page never loads a tracking pixel and the PDF renderer never fetches a third-party host.
 */
function safePhotoUrl(raw) {
    if (typeof raw !== "string")
        return "";
    const value = raw.trim();
    if (!value)
        return "";
    if ((0, samplePhotos_1.isKnownSamplePhoto)(value))
        return value;
    if (!/^data:image\/(png|jpe?g|webp);base64,/i.test(value))
        return "";
    return safeImageUrl(value);
}
/** First header photoUrl the API refuses (BUG-1294), as an error message, or null. */
function photoUrlError(content) {
    if (!isRecord(content) || !Array.isArray(content.sections))
        return null;
    for (const section of content.sections) {
        if (!isRecord(section))
            continue;
        const url = section.photoUrl;
        if (url === undefined || url === null || url === "")
            continue;
        if (typeof url !== "string" || !safePhotoUrl(url)) {
            return "Photo must be an uploaded PNG, JPEG or WebP image";
        }
    }
    return null;
}
/** The editor's Background swatches (DesignPanel BACKGROUNDS) and export paperBg. */
exports.DESIGN_BACKGROUNDS = ["white", "soft-gray", "mint", "warm"];
const HEX = zod_1.z.string().regex(/^#[0-9a-f]{3,8}$/i);
const LEVEL = zod_1.z.number().finite().min(0).max(10);
/** BUG-1299: every design value the app knows, with its allowed enum or range. */
exports.designSchema = zod_1.z
    .object({
    accentColor: HEX,
    inkColor: HEX,
    fontFamily: zod_1.z.string().trim().min(1).max(60).regex(/^[\w .'-]+$/),
    fontSize: LEVEL,
    lineHeight: LEVEL,
    pageMargins: zod_1.z.number().finite().min(0).max(8),
    sectionSpacing: LEVEL,
    columnLayout: zod_1.z.enum(["single", "wide-left", "equal", "wide-right"]),
    background: zod_1.z.enum(exports.DESIGN_BACKGROUNDS),
    showBranding: zod_1.z.boolean(),
    pageSize: zod_1.z.string().max(20).refine((v) => /^a4$/i.test(v.trim()) || (0, layout_1.isLetterPage)(v), "pageSize"),
    headerStyle: zod_1.z.enum(["default", "banner", "centered"]),
    photoPosition: zod_1.z.enum(["left", "right"]),
    titlePlacement: zod_1.z.enum(["below", "beside"]),
    sectionHeadingStyle: zod_1.z.enum(["underline", "icon-line", "numbered", "banner", "centered-rule", "ruled-center"]),
    contactLayout: zod_1.z.enum(["row", "grid"]),
    entryLayout: zod_1.z.enum(["side-meta", "stacked", "date-left"]),
    headerMonogram: zod_1.z.boolean(),
    listColumns: zod_1.z.number().int().min(1).max(4),
    density: zod_1.z.enum(["comfortable", "compact"]),
    // Editor Page Setup (inches) and Alignments & Layouts.
    marginXIn: zod_1.z.number().finite().min(0.25).max(1.5),
    marginYIn: zod_1.z.number().finite().min(0.25).max(1.5),
    headerAlign: zod_1.z.enum(["left", "center", "right"]),
    dateAlign: zod_1.z.enum(["left", "right"]),
    locationAlign: zod_1.z.enum(["left", "right"]),
    skillsArrangement: zod_1.z.enum(["comma", "comma-list", "columns"]),
    // Plan A one-tap look.
    lookId: zod_1.z.enum(["classic", "compact", "modern", "spacious", "ats", "skills-first"]),
})
    .partial();
/** Short 400 message for the first invalid design value, or null. Unknown keys are dropped later. */
function designError(design) {
    if (design === undefined)
        return null;
    if (!isRecord(design))
        return "Invalid design";
    const known = pick(design, DESIGN_KEYS);
    // A missing optional value may arrive as null from older clients: treat it as unset.
    for (const key of Object.keys(known))
        if (known[key] === null)
            delete known[key];
    const parsed = exports.designSchema.safeParse(known);
    if (parsed.success)
        return null;
    const issue = parsed.error.issues[0];
    return `Invalid design value: ${issue?.path.join(".") || "design"}`;
}
