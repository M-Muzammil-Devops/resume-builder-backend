"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const passwordPolicy_1 = require("./passwordPolicy");
(0, node_test_1.test)("BUG-201 / BUG-080 rejects weak passwords", () => {
    for (const weak of ["123456", "aaaaaa", "password", "abcdef"]) {
        strict_1.default.ok((0, passwordPolicy_1.passwordError)(weak), weak);
    }
});
(0, node_test_1.test)("accepts a mixed password", () => {
    strict_1.default.equal((0, passwordPolicy_1.passwordError)("BlueRiver92"), null);
});
