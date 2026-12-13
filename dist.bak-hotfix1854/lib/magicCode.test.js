"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const magicCode_1 = require("./magicCode");
const ephemeral_1 = require("./ephemeral");
const emailTemplates_1 = require("./emailTemplates");
(0, node_test_1.test)("magic code: always 6 digits", () => {
    for (let i = 0; i < 200; i++)
        strict_1.default.match((0, magicCode_1.generateMagicCode)(), /^\d{6}$/);
});
(0, node_test_1.test)("magic code: stored as an HMAC bound to the email; compare is exact", () => {
    const h = (0, magicCode_1.hashMagicCode)("secret", "a@b.com", "012345");
    strict_1.default.notEqual(h, "012345");
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("secret", "a@b.com", "012345", h), true);
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("secret", "A@B.com", "012345", h), true);
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("secret", "c@b.com", "012345", h), false);
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("secret", "a@b.com", "012346", h), false);
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("other", "a@b.com", "012345", h), false);
    strict_1.default.equal((0, magicCode_1.magicCodeMatches)("secret", "a@b.com", "12345", h), false);
});
(0, node_test_1.test)("magic code: typed input keeps only digits", () => {
    strict_1.default.equal((0, magicCode_1.normalizeMagicCode)(" 12 34-56 "), "123456");
    strict_1.default.equal((0, magicCode_1.normalizeMagicCode)("1234567"), "123456");
});
(0, node_test_1.test)("ephemeral store (memory fallback): take is single use, counters count", async () => {
    (0, ephemeral_1.__clearEphemeralForTests)();
    await (0, ephemeral_1.ephSet)("k", { a: 1 }, 60);
    strict_1.default.deepEqual(await (0, ephemeral_1.ephGet)("k"), { a: 1 });
    strict_1.default.deepEqual(await (0, ephemeral_1.ephTake)("k"), { a: 1 });
    strict_1.default.equal(await (0, ephemeral_1.ephTake)("k"), null);
    strict_1.default.equal(await (0, ephemeral_1.ephIncr)("c", 60), 1);
    strict_1.default.equal(await (0, ephemeral_1.ephIncr)("c", 60), 2);
});
(0, node_test_1.test)("magic code email: code in subject, text and HTML; no links", () => {
    const mail = (0, emailTemplates_1.magicCodeEmail)("482913", { minutes: 10 });
    strict_1.default.match(mail.subject, /482913/);
    strict_1.default.match(mail.text, /482913/);
    strict_1.default.match(mail.text, /10 minutes/);
    strict_1.default.match(mail.html, />4</);
    strict_1.default.doesNotMatch(mail.html, /href="http/);
});
