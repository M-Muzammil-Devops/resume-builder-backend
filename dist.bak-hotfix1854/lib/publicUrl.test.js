"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const publicUrl_1 = require("./publicUrl");
(0, node_test_1.test)("BUG-067 / BUG-100 prefers APP_URL and never invents loopback", () => {
    strict_1.default.equal((0, publicUrl_1.resolvePublicAppUrl)({
        appUrl: "https://app.example.com",
        host: "127.0.0.1:3000",
    }), "https://app.example.com");
    strict_1.default.equal((0, publicUrl_1.resolvePublicAppUrl)({
        appUrl: "http://127.0.0.1:3000",
        forwardedHost: "app.example.com",
        forwardedProto: "https",
    }), "https://app.example.com");
    strict_1.default.equal((0, publicUrl_1.resolvePublicAppUrl)({ appUrl: "", host: "127.0.0.1:3000", fallback: "" }), "");
});
