"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const urls_1 = require("./urls");
(0, node_test_1.test)("trailing slashes never produce double slashes", () => {
    strict_1.default.equal((0, urls_1.stripTrailingSlash)("https://x.example.com/"), "https://x.example.com");
    strict_1.default.equal((0, urls_1.stripTrailingSlash)("https://x.example.com///"), "https://x.example.com");
    strict_1.default.equal((0, urls_1.joinUrl)("https://x.example.com/", "/verify-email"), "https://x.example.com/verify-email");
    strict_1.default.equal((0, urls_1.joinUrl)("https://x.example.com/rb-api/", "/uploads/", "a.png"), "https://x.example.com/rb-api/uploads/a.png");
    strict_1.default.equal((0, urls_1.originOf)("https://x.example.com/some/path/"), "https://x.example.com");
});
(0, node_test_1.test)("weak JWT secrets are rejected", () => {
    strict_1.default.equal((0, urls_1.weakSecretReason)(undefined), "is missing");
    strict_1.default.equal((0, urls_1.weakSecretReason)("change-me-to-a-long-random-string"), "is a placeholder value");
    strict_1.default.equal((0, urls_1.weakSecretReason)("dev-secret-change-me"), "is a placeholder value");
    strict_1.default.equal((0, urls_1.weakSecretReason)("short-but-random-123"), "is shorter than 32 characters");
    strict_1.default.equal((0, urls_1.weakSecretReason)("a".repeat(16) + "Zx9!kP2qLm7vB4nR8tY1"), null);
});
