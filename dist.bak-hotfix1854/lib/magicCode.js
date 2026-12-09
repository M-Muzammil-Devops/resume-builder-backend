"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MAGIC_WINDOW_SECONDS = exports.MAGIC_REQUESTS_PER_IP = exports.MAGIC_CODES_PER_EMAIL = exports.MAGIC_CODE_MAX_ATTEMPTS = exports.MAGIC_CODE_TTL_SECONDS = void 0;
exports.generateMagicCode = generateMagicCode;
exports.normalizeMagicCode = normalizeMagicCode;
exports.hashMagicCode = hashMagicCode;
exports.magicCodeMatches = magicCodeMatches;
const crypto_1 = require("crypto");
/** Email magic code: 6 digits, 10 minutes, stored only as an HMAC, 5 tries. */
exports.MAGIC_CODE_TTL_SECONDS = 10 * 60;
exports.MAGIC_CODE_MAX_ATTEMPTS = 5;
/** Codes per email per window, and requests per IP per window. */
exports.MAGIC_CODES_PER_EMAIL = 3;
exports.MAGIC_REQUESTS_PER_IP = 10;
exports.MAGIC_WINDOW_SECONDS = 15 * 60;
function generateMagicCode() {
    return String((0, crypto_1.randomInt)(0, 1_000_000)).padStart(6, "0");
}
function normalizeMagicCode(input) {
    return String(input ?? "").replace(/\D/g, "").slice(0, 6);
}
function hashMagicCode(secret, email, code) {
    return (0, crypto_1.createHmac)("sha256", secret).update(`magic:${email.toLowerCase()}:${code}`).digest("hex");
}
function magicCodeMatches(secret, email, code, storedHash) {
    if (!/^\d{6}$/.test(code) || !/^[0-9a-f]{64}$/.test(storedHash))
        return false;
    const a = Buffer.from(hashMagicCode(secret, email, code), "hex");
    const b = Buffer.from(storedHash, "hex");
    return a.length === b.length && (0, crypto_1.timingSafeEqual)(a, b);
}
