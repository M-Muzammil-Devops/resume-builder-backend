"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const zod_1 = require("zod");
require("./zodMessages");
const httpErrors_1 = require("./httpErrors");
const msg = (schema, v) => {
    const r = schema.safeParse(v);
    strict_1.default.equal(r.success, false);
    return r.error.issues[0].message;
};
// BUG-1630: snapshot of the copy users see
(0, node_test_1.default)("friendly zod defaults", () => {
    strict_1.default.equal(msg(zod_1.z.object({ a: zod_1.z.string() }), {}), "Required");
    strict_1.default.equal(msg(zod_1.z.string(), 5), "Must be text");
    strict_1.default.equal(msg(zod_1.z.number().int(), 1.5), "Must be a whole number");
    strict_1.default.equal(msg(zod_1.z.string().min(1), ""), "Required");
    strict_1.default.equal(msg(zod_1.z.string().min(8), "abc"), "Must be at least 8 characters");
    strict_1.default.equal(msg(zod_1.z.string().max(3), "abcd"), "Must be at most 3 characters");
    strict_1.default.equal(msg(zod_1.z.number().max(10), 11), "Must be at most 10");
    strict_1.default.equal(msg(zod_1.z.array(zod_1.z.string()).min(1), []), "Add at least one item");
    strict_1.default.equal(msg(zod_1.z.string().email(), "x"), "Enter a valid email");
    strict_1.default.equal(msg(zod_1.z.string().url(), "x"), "Enter a valid URL");
    strict_1.default.equal(msg(zod_1.z.enum(["a", "b"]), "c"), "Choose one of: a, b");
    strict_1.default.equal(msg(zod_1.z.object({}).strict(), { zz: 1 }), "Unknown field: zz");
});
(0, node_test_1.default)("custom messages are kept, values never echoed", () => {
    strict_1.default.equal(msg(zod_1.z.string().min(8, "Use 8+ characters"), "a"), "Use 8+ characters");
    const custom = zod_1.z.string().superRefine((_v, ctx) => ctx.addIssue({ code: "custom", message: "Nope" }));
    strict_1.default.equal(msg(custom, "x"), "Nope");
    const r = zod_1.z.object({ content: zod_1.z.string() }).safeParse({ content: { secret: "s3cr3t" } });
    const body = (0, httpErrors_1.publicError)(r.error);
    strict_1.default.equal(body.body.message, "content: Must be text");
    strict_1.default.ok(!JSON.stringify(body).includes("s3cr3t"));
});
