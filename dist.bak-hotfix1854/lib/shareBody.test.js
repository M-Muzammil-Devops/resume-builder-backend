"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const resumes_1 = require("../routes/resumes");
(0, node_test_1.default)("invalid share expiry is a 400-style message, not a crash", () => {
    for (const expiresInDays of [-1, 0, "abc", 100000]) {
        const parsed = (0, resumes_1.parseShareBody)({ enabled: true, expiresInDays });
        strict_1.default.equal("error" in parsed, true);
    }
    strict_1.default.deepEqual((0, resumes_1.parseShareBody)({ enabled: true, expiresInDays: 7 }), {
        enabled: true,
        expiresInDays: 7,
    });
    strict_1.default.deepEqual((0, resumes_1.parseShareBody)({ enabled: true, expiresInDays: null }), {
        enabled: true,
        expiresInDays: null,
    });
});
