"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const userAgent_1 = require("./userAgent");
(0, node_test_1.default)("parses common desktop and mobile user agents", () => {
    const chromeWin = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36");
    strict_1.default.deepEqual(chromeWin, { browser: "Chrome 131", os: "Windows", device: "desktop" });
    const edge = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36 Edg/131.0.2903.70");
    strict_1.default.equal(edge.browser, "Edge 131");
    const iphone = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (iPhone; CPU iPhone OS 17_5 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.5 Mobile/15E148 Safari/604.1");
    strict_1.default.deepEqual(iphone, { browser: "Safari 17", os: "iOS 17", device: "mobile" });
    const android = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36");
    strict_1.default.deepEqual(android, { browser: "Chrome 131", os: "Android 14", device: "mobile" });
    const tablet = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (Linux; Android 13; SM-X700) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36");
    strict_1.default.equal(tablet.device, "tablet");
    const firefoxMac = (0, userAgent_1.parseUserAgent)("Mozilla/5.0 (Macintosh; Intel Mac OS X 14.5; rv:132.0) Gecko/20100101 Firefox/132.0");
    strict_1.default.deepEqual(firefoxMac, { browser: "Firefox 132", os: "macOS", device: "desktop" });
});
(0, node_test_1.default)("bots and empty values", () => {
    strict_1.default.equal((0, userAgent_1.parseUserAgent)("curl/8.5.0").device, "bot");
    strict_1.default.equal((0, userAgent_1.parseUserAgent)("Googlebot/2.1 (+http://www.google.com/bot.html)").device, "bot");
    strict_1.default.deepEqual((0, userAgent_1.parseUserAgent)(""), { browser: "Unknown", os: "Unknown", device: "unknown" });
    strict_1.default.deepEqual((0, userAgent_1.parseUserAgent)(null), { browser: "Unknown", os: "Unknown", device: "unknown" });
});
