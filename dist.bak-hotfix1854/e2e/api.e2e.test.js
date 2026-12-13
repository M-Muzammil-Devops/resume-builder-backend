"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * Live API checks for BUG-065, BUG-066, BUG-200 (partially) and BUG-705.
 * Run against a deployed API:  RB_API_URL=https://<host>/rb-api npm run test:e2e
 * Export checks also need RB_TOKEN (access token) and RB_RESUME_ID.
 * Nothing here is hard-coded to a host; every check is skipped when its env is missing.
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const API = (process.env.RB_API_URL || "").replace(/\/$/, "");
const TOKEN = process.env.RB_TOKEN || "";
const RESUME_ID = process.env.RB_RESUME_ID || "";
const LEAK = /verifyUrl|resetUrl|mailError|token=|SMTP|mail server/i;
async function post(path, body, token) {
    const res = await fetch(`${API}${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(token ? { Authorization: `Bearer ${token}` } : {}) },
        body: JSON.stringify(body),
    });
    return { status: res.status, type: res.headers.get("content-type") || "", buf: Buffer.from(await res.arrayBuffer()) };
}
(0, node_test_1.default)("BUG-065 forgot-password: identical generic body for existing and unknown e-mail", { skip: !API || !process.env.RB_EXISTING_EMAIL }, async () => {
    const known = await post("/auth/forgot-password", { email: process.env.RB_EXISTING_EMAIL });
    const unknown = await post("/auth/forgot-password", { email: `nobody-${Date.now()}@example.invalid` });
    strict_1.default.equal(known.status, unknown.status);
    strict_1.default.equal(known.buf.toString(), unknown.buf.toString());
    strict_1.default.equal(LEAK.test(known.buf.toString()), false);
});
(0, node_test_1.default)("BUG-066 register / duplicate / unverified login / resend never leak verify links or mail errors", { skip: !API }, async () => {
    const email = `rb-e2e-${Date.now()}@example.invalid`;
    const password = "Qa-e2e-Passw0rd!";
    const responses = [
        await post("/auth/register", { email, password, name: "E2E" }),
        await post("/auth/register", { email, password, name: "E2E" }),
        await post("/auth/login", { email, password }),
        await post("/auth/resend-verification", { email }),
    ];
    for (const r of responses)
        strict_1.default.equal(LEAK.test(r.buf.toString()), false, r.buf.toString());
    strict_1.default.equal(responses[1].status, 409);
    strict_1.default.equal(responses[2].status, 403);
});
const EXPECT = {
    pdf: { type: /^application\/pdf/, magic: (b) => b.subarray(0, 4).toString("latin1") === "%PDF" },
    docx: { type: /^application\/vnd\.openxmlformats-officedocument\.wordprocessingml\.document/, magic: (b) => b.subarray(0, 2).toString("latin1") === "PK" },
    txt: { type: /^text\/plain/, magic: (b) => b.length > 0 && !b.subarray(0, 1).toString().startsWith("{") },
};
for (const format of ["pdf", "docx", "txt"]) {
    (0, node_test_1.default)(`BUG-705 POST /export/:id format=${format} returns 200 with the right type and magic bytes`, { skip: !API || !TOKEN || !RESUME_ID, timeout: 90000 }, async () => {
        const r = await post(`/export/${RESUME_ID}`, { format }, TOKEN);
        strict_1.default.equal(r.status, 200, r.buf.toString().slice(0, 300));
        strict_1.default.match(r.type, EXPECT[format].type);
        strict_1.default.ok(EXPECT[format].magic(r.buf));
        strict_1.default.equal(/Waiting for selector/.test(r.buf.toString("latin1").slice(0, 400)), false);
    });
}
