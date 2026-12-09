"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.SECRET_PLACEHOLDERS = void 0;
exports.stripTrailingSlash = stripTrailingSlash;
exports.joinUrl = joinUrl;
exports.originOf = originOf;
exports.isLoopbackUrl = isLoopbackUrl;
exports.weakSecretReason = weakSecretReason;
/** Strip trailing slashes so `${base}/path` never produces "//". */
function stripTrailingSlash(value) {
    return (value || "").trim().replace(/\/+$/, "");
}
/** Join a base URL and path segments with exactly one slash between each part. */
function joinUrl(base, ...parts) {
    let out = stripTrailingSlash(base);
    for (const part of parts) {
        const clean = (part || "").replace(/^\/+|\/+$/g, "");
        if (!clean)
            continue;
        out = out ? `${out}/${clean}` : clean;
    }
    return out;
}
/** scheme://host[:port] of a URL, or "" when it cannot be parsed. */
function originOf(value) {
    const raw = stripTrailingSlash(value);
    if (!raw)
        return "";
    try {
        return new URL(raw).origin;
    }
    catch {
        return "";
    }
}
function isLoopbackUrl(value) {
    return /^https?:\/\/(localhost|127\.0\.0\.1|\[::1\])(:|\/|$)/i.test((value || "").trim());
}
exports.SECRET_PLACEHOLDERS = [
    "change-me-to-a-long-random-string",
    "dev-secret-change-me",
    "changeme",
    "secret",
    "your-secret",
    "your_jwt_secret",
];
/** Why a secret is unsafe for production, or null when it is fine. Never includes the value. */
function weakSecretReason(value) {
    const v = (value || "").trim();
    if (!v)
        return "is missing";
    const lower = v.toLowerCase();
    if (exports.SECRET_PLACEHOLDERS.includes(lower) || /change[-_ ]?me|placeholder|^your[-_]/i.test(lower)) {
        return "is a placeholder value";
    }
    if (v.length < 32)
        return "is shorter than 32 characters";
    return null;
}
