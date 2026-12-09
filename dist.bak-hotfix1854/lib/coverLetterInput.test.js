"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const coverLetterInput_1 = require("./coverLetterInput");
(0, node_test_1.default)("BUG-315 cover letter input strips markup and caps length", () => {
    const parsed = coverLetterInput_1.coverLetterCreate.parse({ title: "<b>Hello</b>", body: "<script>x</script>Dear team" });
    strict_1.default.equal(parsed.title, "Hello");
    strict_1.default.equal(parsed.body, "xDear team");
    strict_1.default.equal((0, coverLetterInput_1.cleanTitle)("   "), "Untitled Cover Letter");
    strict_1.default.equal(coverLetterInput_1.coverLetterUpdate.safeParse({}).success, false);
    strict_1.default.equal((0, coverLetterInput_1.letterFileName)("Cover / Letter: ACME"), "Cover Letter ACME");
});
