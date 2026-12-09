"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const adminAccess_1 = require("./adminAccess");
const adminV2_1 = require("../routes/adminV2");
const member = (role) => ({
    ...(0, adminAccess_1.roleDefaults)(role),
    source: "team",
    role,
    superAdmin: role === "SUPER_ADMIN",
    memberId: "m1",
});
(0, node_test_1.test)("RBAC: reads need canRead, writes canWrite, DELETE canDelete, billing/system/team their own flag", () => {
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/me"), []);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/users"), ["canRead"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("PATCH", "/admin/users/:id/status"), ["canRead", "canWrite"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("DELETE", "/admin/users/:id"), ["canRead", "canDelete"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/billing/invoices/:id/pdf"), ["canRead", "canBilling"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/health"), ["canRead", "canSystem"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("POST", "/admin/team/invite"), ["canRead", "superAdmin"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/rb-api/admin/audit?take=5"), ["canRead", "canSystem"]);
    strict_1.default.equal((0, adminAccess_1.allowed)(member("ANALYST"), (0, adminAccess_1.permissionFor)("GET", "/admin/overview")), null);
    strict_1.default.equal((0, adminAccess_1.allowed)(member("ANALYST"), (0, adminAccess_1.permissionFor)("PATCH", "/admin/users/:id/plan")), "canWrite");
    strict_1.default.equal((0, adminAccess_1.allowed)(member("SUPPORT"), (0, adminAccess_1.permissionFor)("DELETE", "/admin/users/:id")), "canDelete");
    strict_1.default.equal((0, adminAccess_1.allowed)(member("OPERATIONS"), (0, adminAccess_1.permissionFor)("GET", "/admin/billing")), "canBilling");
    strict_1.default.equal((0, adminAccess_1.allowed)(member("OPERATIONS"), (0, adminAccess_1.permissionFor)("POST", "/admin/team/invite")), "superAdmin");
    strict_1.default.equal((0, adminAccess_1.allowed)(member("SUPER_ADMIN"), (0, adminAccess_1.permissionFor)("DELETE", "/admin/team/:id")), null);
});
(0, node_test_1.test)("dashboard time helpers use PKT (UTC+5) days and find peak / quiet windows", () => {
    const at = Date.UTC(2026, 10, 27, 20, 30); // 01:30 PKT on Nov 28
    strict_1.default.equal((0, adminV2_1.pktDayKey)(at), "2026-11-28");
    strict_1.default.equal(new Date((0, adminV2_1.pktDayStart)(at)).toISOString(), "2026-11-27T19:00:00.000Z");
    strict_1.default.equal((0, adminV2_1.rangeStart)("7d", at).toISOString(), "2026-11-21T19:00:00.000Z");
    const hours = Array.from({ length: 24 }, (_, h) => (h === 21 || h === 22 ? 50 : h >= 2 && h <= 5 ? 0 : 5));
    const w = (0, adminV2_1.peakWindows)(hours);
    strict_1.default.equal(w.peak.from, 21);
    strict_1.default.equal(w.peak.label, "9 PM – 11 PM");
    strict_1.default.equal(w.quiet.from, 2);
});
(0, node_test_1.test)("settings: read with canRead, change with canSystem", () => {
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/settings"), ["canRead"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("PATCH", "/admin/settings"), ["canRead", "canSystem"]);
    strict_1.default.deepEqual((0, adminAccess_1.permissionFor)("GET", "/admin/audio-jobs"), ["canRead"]);
});
