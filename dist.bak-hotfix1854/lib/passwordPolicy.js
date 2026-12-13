"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.PASSWORD_HINT = void 0;
exports.passwordError = passwordError;
const COMMON = new Set([
    "password",
    "password1",
    "123456",
    "12345678",
    "123456789",
    "aaaaaa",
    "aaaaaaa1",
    "abcdef",
    "abcdefgh",
    "qwerty",
    "qwertyui",
    "letmein",
    "letmein1",
    "admin123",
    "iloveyou",
]);
exports.PASSWORD_HINT = "Use at least 8 characters with a letter and a number.";
/** Returns a user-facing error, or null when the password is acceptable. */
function passwordError(password) {
    if (password.length < 8 || password.length > 128)
        return exports.PASSWORD_HINT;
    if (!/[A-Za-z]/.test(password) || !/[0-9]/.test(password))
        return exports.PASSWORD_HINT;
    if (COMMON.has(password.toLowerCase()))
        return "Choose a less common password.";
    return null;
}
