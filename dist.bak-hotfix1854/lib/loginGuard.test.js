"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const loginGuard_1 = require("./loginGuard");
(0, node_test_1.test)("BUG-202 lockout follows the account, not a client address", () => {
    const email = `qa-lock-${Date.now()}@example.com`;
    strict_1.default.equal((0, loginGuard_1.loginBlocked)(email), false);
    for (let i = 0; i < 5; i += 1)
        (0, loginGuard_1.recordLoginFailure)(email);
    strict_1.default.equal((0, loginGuard_1.loginBlocked)(email), true);
    (0, loginGuard_1.clearLoginFailures)(email);
    strict_1.default.equal((0, loginGuard_1.loginBlocked)(email), false);
});
