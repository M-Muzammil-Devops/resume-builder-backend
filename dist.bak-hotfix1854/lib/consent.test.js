"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const consent_1 = require("./consent");
(0, node_test_1.default)("parses the rb_consent cookie value", () => {
    strict_1.default.deepEqual((0, consent_1.parseConsentValue)("1.010.Ab3_x9-Qw.1764000000"), {
        version: 1,
        preferences: false,
        analytics: true,
        marketing: false,
        anonId: "Ab3_x9-Qw",
        at: 1764000000,
    });
    strict_1.default.equal((0, consent_1.parseConsentValue)("1.01.Ab3_x9-Qw.1"), null);
    strict_1.default.equal((0, consent_1.parseConsentValue)("garbage"), null);
    strict_1.default.equal((0, consent_1.parseConsentValue)("1.111.short.1"), null);
});
(0, node_test_1.default)("reads it from a Cookie header and ignores other versions", () => {
    const rec = (0, consent_1.consentFromCookieHeader)("a=1; rb_consent=1.111.abcdefgh12.1764000000; b=2");
    strict_1.default.equal(rec?.analytics, true);
    strict_1.default.equal((0, consent_1.consentFromCookieHeader)("rb_consent=9.111.abcdefgh12.1764000000"), null);
    strict_1.default.equal((0, consent_1.consentFromCookieHeader)(undefined), null);
});
(0, node_test_1.default)("labels the consent action", () => {
    strict_1.default.equal((0, consent_1.consentAction)({ preferences: true, analytics: true, marketing: true }), "accept_all");
    strict_1.default.equal((0, consent_1.consentAction)({ preferences: false, analytics: false, marketing: false }), "reject_all");
    strict_1.default.equal((0, consent_1.consentAction)({ preferences: true, analytics: false, marketing: false }), "custom");
});
