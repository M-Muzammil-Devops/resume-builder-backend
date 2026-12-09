"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const resumeContent_1 = require("./resumeContent");
(0, node_test_1.default)("BUG-1240 values the user types are stored even if they match sample text", () => {
    const clean = (0, resumeContent_1.cleanResumeValue)({
        school: "University Name",
        contact: { email: "hello@email.com" },
        items: [{ company: "Company Name" }],
    });
    strict_1.default.equal(clean.school, "University Name");
    strict_1.default.equal(clean.contact.email, "hello@email.com");
    strict_1.default.equal(clean.items[0].company, "Company Name");
});
(0, node_test_1.default)("summary content is capped", () => {
    const clean = (0, resumeContent_1.cleanResumeValue)({ content: "a".repeat(28000) });
    strict_1.default.equal(clean.content.length, 2000);
});
