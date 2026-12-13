"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const adminSearch_1 = require("./adminSearch");
(0, node_test_1.default)("BUG-800 admin user search filters by email or name", () => {
    strict_1.default.deepEqual((0, adminSearch_1.adminUserWhere)(undefined), { role: "user" });
    strict_1.default.deepEqual((0, adminSearch_1.adminUserWhere)("   "), { role: "user" });
    const where = (0, adminSearch_1.adminUserWhere)(" qa-p8a ");
    strict_1.default.equal(where.OR[0].email.contains, "qa-p8a");
    strict_1.default.equal(where.OR[0].email.mode, "insensitive");
    strict_1.default.equal(where.OR[1].name.contains, "qa-p8a");
});
