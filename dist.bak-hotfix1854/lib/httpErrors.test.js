"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const zod_1 = require("zod");
const httpErrors_1 = require("./httpErrors");
(0, node_test_1.default)("BUG-1103 validation errors are 400 with a short message", () => {
    const result = zod_1.z.object({ layoutKey: zod_1.z.string(), content: zod_1.z.object({}) }).safeParse({});
    strict_1.default.equal(result.success, false);
    if (result.success)
        return;
    const mapped = (0, httpErrors_1.publicError)(result.error);
    strict_1.default.equal(mapped.status, 400);
    strict_1.default.equal(mapped.body.error, "Invalid request");
    strict_1.default.match(mapped.body.message || "", /layoutKey/);
});
(0, node_test_1.default)("BUG-802 Prisma not-found is 404 without internals", () => {
    const err = Object.assign(new Error("Invalid `prisma.landingTemplate.delete()` invocation in\nd:\\Github_Repo\\Resume-Builder\\backend\\src\\routes\\admin.ts:309"), {
        code: "P2025",
        clientVersion: "6.5.0",
    });
    const mapped = (0, httpErrors_1.publicError)(err);
    strict_1.default.equal(mapped.status, 404);
    strict_1.default.equal(JSON.stringify(mapped.body).includes("admin.ts"), false);
});
(0, node_test_1.default)("BUG-1103 Prisma validation and unknown errors never leak text", () => {
    const validation = Object.assign(new Error("Invalid `prisma.resume.create()` invocation: Argument `userId` ... cmh123"), {
        name: "PrismaClientValidationError",
    });
    const v = (0, httpErrors_1.publicError)(validation);
    strict_1.default.equal(v.status, 400);
    strict_1.default.equal(/prisma|userId|cmh123/i.test(JSON.stringify(v.body)), false);
    const crash = (0, httpErrors_1.publicError)(new Error("ENOENT D:\\secret\\path.ts:1"));
    strict_1.default.equal(crash.status, 500);
    strict_1.default.equal(/ENOENT|secret|\.ts/.test(JSON.stringify(crash.body)), false);
});
(0, node_test_1.default)("Fastify client errors keep their status without paths", () => {
    const err = Object.assign(new Error("Body is not valid JSON but content-type is set to 'application/json'"), { statusCode: 400 });
    const mapped = (0, httpErrors_1.publicError)(err);
    strict_1.default.equal(mapped.status, 400);
});
