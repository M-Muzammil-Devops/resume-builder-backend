"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const activity_1 = require("./activity");
const geoip_1 = require("./geoip");
(0, node_test_1.default)("csv cells are quoted and formula-safe", () => {
    strict_1.default.equal((0, activity_1.csvCell)("plain"), "plain");
    strict_1.default.equal((0, activity_1.csvCell)('a,"b"'), '"a,""b"""');
    strict_1.default.equal((0, activity_1.csvCell)("=HYPERLINK(1)"), "'=HYPERLINK(1)");
    strict_1.default.equal((0, activity_1.csvCell)(null), "");
    strict_1.default.equal((0, activity_1.toCsv)(["a", "b"], [[1, "x"]]), "a,b\r\n1,x\r\n");
});
(0, node_test_1.default)("date bounds and filters", () => {
    strict_1.default.equal((0, activity_1.parseDateBound)("2026-11-24", true)?.toISOString(), "2026-11-24T23:59:59.999Z");
    strict_1.default.equal((0, activity_1.parseDateBound)("2026-11-24", false)?.toISOString(), "2026-11-24T00:00:00.000Z");
    strict_1.default.equal((0, activity_1.parseDateBound)("nope", false), undefined);
    const w = (0, activity_1.activityWhere)({ country: "Unknown", device: "mobile", search: "ali" });
    strict_1.default.equal(w.country, null);
    strict_1.default.equal(w.device, "mobile");
    strict_1.default.equal(Array.isArray(w.OR), true);
});
(0, node_test_1.default)("private addresses are never geolocated", () => {
    for (const ip of ["127.0.0.1", "10.1.2.3", "192.168.0.9", "172.20.1.1", "::1", "fd00::1", "100.64.0.1", "::ffff:10.0.0.1"]) {
        strict_1.default.equal((0, geoip_1.isPrivateIp)(ip), true, ip);
    }
    strict_1.default.equal((0, geoip_1.isPrivateIp)("8.8.8.8"), false);
    strict_1.default.equal((0, geoip_1.isPrivateIp)("2001:4860:4860::8888"), false);
});
