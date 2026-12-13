"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const fastify_1 = __importDefault(require("fastify"));
const jwt_1 = __importDefault(require("@fastify/jwt"));
const coverLetters_1 = require("./coverLetters");
const chrome_1 = require("../lib/chrome");
const coverLetterGen_fixture_1 = require("../lib/coverLetterGen.fixture");
/** Minimal in-memory stand-in for the Prisma calls the cover-letter routes make. */
function fakeDb() {
    const users = [
        { id: "u1", name: "Sara Malik", email: "sara@example.com" },
        { id: "u2", name: "Other", email: "other@example.com" },
    ];
    const resumes = [
        { id: "r1", userId: "u1", title: "DevOps CV", content: coverLetterGen_fixture_1.RESUME_CONTENT, design: { pageSize: "A4" }, isComplete: true, updatedAt: new Date() },
        { id: "r2", userId: "u1", title: "Draft CV", content: coverLetterGen_fixture_1.RESUME_CONTENT, design: {}, isComplete: false, updatedAt: new Date() },
        { id: "r3", userId: "u2", title: "Theirs", content: coverLetterGen_fixture_1.RESUME_CONTENT, design: {}, isComplete: true, updatedAt: new Date() },
    ];
    const letters = [];
    let n = 0;
    const match = (row, where = {}) => Object.entries(where).every(([k, v]) => row[k] === v);
    const pick = (row, select) => row && select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : row ?? null;
    const table = (rows) => ({
        findFirst: async ({ where, select }) => pick(rows.find((r) => match(r, where)), select),
        findUnique: async ({ where, select }) => pick(rows.find((r) => match(r, where)), select),
        create: async ({ data }) => {
            const row = { id: `cl${++n}`, createdAt: new Date(), updatedAt: new Date(), tone: "professional", resumeUpdatedAfter: false, ...data };
            rows.push(row);
            return row;
        },
        update: async ({ where, data }) => {
            const row = rows.find((r) => r.id === where.id);
            for (const [k, v] of Object.entries(data))
                if (v !== undefined)
                    row[k] = v;
            row.updatedAt = new Date();
            return row;
        },
        delete: async ({ where }) => rows.splice(rows.findIndex((r) => r.id === where.id), 1)[0],
    });
    const db = { user: table(users), resume: table(resumes), coverLetter: table(letters) };
    return { db, letters, resumes };
}
async function build(store = fakeDb(), pdf) {
    const app = (0, fastify_1.default)();
    await app.register(jwt_1.default, { secret: "test-secret-test-secret-test-secret" });
    app.decorate("authenticate", async (request, reply) => {
        try {
            await request.jwtVerify();
        }
        catch {
            reply.code(401).send({ error: "Unauthorized" });
        }
    });
    await app.register(coverLetters_1.coverLetterRoutes, { db: store.db, ai: null, ...(pdf ? { pdf } : {}) });
    const auth = (userId) => ({ authorization: `Bearer ${app.jwt.sign({ userId, email: `${userId}@x.y`, role: "user" })}` });
    return { app, auth, store };
}
(0, node_test_1.default)("generate from a finalized resume uses the template fallback without Gemini", async () => {
    const { app, auth, store } = await build();
    const res = await app.inject({
        method: "POST",
        url: "/cover-letters/generate",
        headers: auth("u1"),
        payload: { resumeId: "r1", tone: "concise", targetCompany: "Stripe", targetRole: "Platform Engineer" },
    });
    strict_1.default.equal(res.statusCode, 201);
    const body = res.json();
    strict_1.default.equal(body.source, "template");
    strict_1.default.equal(body.coverLetter.resumeId, "r1");
    strict_1.default.equal(body.coverLetter.tone, "concise");
    strict_1.default.equal(body.coverLetter.targetCompany, "Stripe");
    strict_1.default.match(body.coverLetter.body, /Dear Stripe Hiring Team/);
    strict_1.default.match(body.coverLetter.body, /Sara Malik/);
    strict_1.default.equal(body.coverLetter.resumeUpdatedAfter, false);
    // Generating again updates the same letter (one per resume).
    store.letters[0].resumeUpdatedAfter = true;
    const again = await app.inject({ method: "POST", url: `/cover-letters/${body.coverLetter.id}/regenerate`, headers: auth("u1"), payload: { tone: "enthusiastic" } });
    strict_1.default.equal(again.statusCode, 200);
    strict_1.default.equal(store.letters.length, 1);
    strict_1.default.equal(again.json().coverLetter.tone, "enthusiastic");
    strict_1.default.equal(again.json().coverLetter.targetCompany, "Stripe", "stored target kept on regenerate");
    strict_1.default.equal(again.json().coverLetter.resumeUpdatedAfter, false);
    // Our auto title follows a new company; a title the user wrote is kept.
    const moved = await app.inject({ method: "POST", url: `/cover-letters/${body.coverLetter.id}/regenerate`, headers: auth("u1"), payload: { targetCompany: "Canva" } });
    strict_1.default.match(moved.json().coverLetter.title, /at Canva$/);
    store.letters[0].title = "My letter for Canva";
    const kept = await app.inject({ method: "POST", url: `/cover-letters/${body.coverLetter.id}/regenerate`, headers: auth("u1"), payload: { targetCompany: "Atlassian" } });
    strict_1.default.equal(kept.json().coverLetter.title, "My letter for Canva");
    await app.close();
});
(0, node_test_1.default)("a draft resume needs finalizing first; finalize:true does it in one call", async () => {
    const { app, auth, store } = await build();
    const blocked = await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r2" } });
    strict_1.default.equal(blocked.statusCode, 409);
    strict_1.default.equal(blocked.json().code, "RESUME_NOT_FINALIZED");
    const ok = await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r2", finalize: true } });
    strict_1.default.equal(ok.statusCode, 201);
    strict_1.default.equal(store.resumes.find((r) => r.id === "r2").isComplete, true);
    await app.close();
});
(0, node_test_1.default)("authorization: 401 without a token, 404 for another user's resume or letter", async () => {
    const { app, auth } = await build();
    strict_1.default.equal((await app.inject({ method: "POST", url: "/cover-letters/generate", payload: { resumeId: "r1" } })).statusCode, 401);
    strict_1.default.equal((await app.inject({ method: "GET", url: "/cover-letters/x/download?format=pdf" })).statusCode, 401);
    strict_1.default.equal((await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r3" } })).statusCode, 404);
    const mine = await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r1" } });
    const id = mine.json().coverLetter.id;
    for (const [method, url] of [
        ["GET", `/cover-letters/${id}`],
        ["GET", `/cover-letters/${id}/download?format=docx`],
        ["GET", `/cover-letters/${id}/download?format=pdf`],
        ["POST", `/cover-letters/${id}/regenerate`],
        ["PATCH", `/cover-letters/${id}`],
        ["DELETE", `/cover-letters/${id}`],
    ]) {
        const res = await app.inject({ method, url, headers: auth("u2"), ...(method === "PATCH" ? { payload: { body: "x" } } : method === "POST" ? { payload: {} } : {}) });
        strict_1.default.equal(res.statusCode, 404, `${method} ${url}`);
    }
    await app.close();
});
(0, node_test_1.default)("download as DOCX (PK) and TXT, and 400 for unknown formats", async () => {
    const { app, auth } = await build();
    const id = (await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r1", targetRole: "SRE" } })).json().coverLetter.id;
    const docx = await app.inject({ method: "GET", url: `/cover-letters/${id}/download?format=docx`, headers: auth("u1") });
    strict_1.default.equal(docx.statusCode, 200);
    strict_1.default.equal(docx.rawPayload.subarray(0, 2).toString(), "PK");
    strict_1.default.match(String(docx.headers["content-type"]), /wordprocessingml/);
    strict_1.default.match(String(docx.headers["content-disposition"]), /^attachment; filename="Cover_Letter_.*\.docx"/);
    const txt = await app.inject({ method: "GET", url: `/cover-letters/${id}/download?format=txt`, headers: auth("u1") });
    strict_1.default.equal(txt.statusCode, 200);
    strict_1.default.match(txt.body, /^Sara Malik/);
    strict_1.default.equal((await app.inject({ method: "GET", url: `/cover-letters/${id}/download?format=exe`, headers: auth("u1") })).statusCode, 400);
    await app.close();
});
(0, node_test_1.default)("download as PDF returns application/pdf with a %PDF- body", async (t) => {
    const real = Boolean((0, chrome_1.resolveChromeExecutable)());
    // Real Chrome when the machine has one; otherwise a stub renderer still checks the route contract.
    const stub = real ? undefined : async (html) => Buffer.from(`%PDF-1.4\n% ${html.length}\n%%EOF`);
    if (!real)
        t.diagnostic("Chrome not found: using a stub PDF renderer");
    const { app, auth } = await build(fakeDb(), stub);
    const id = (await app.inject({ method: "POST", url: "/cover-letters/generate", headers: auth("u1"), payload: { resumeId: "r1" } })).json().coverLetter.id;
    const pdf = await app.inject({ method: "GET", url: `/cover-letters/${id}/download?format=pdf`, headers: auth("u1") });
    strict_1.default.equal(pdf.statusCode, 200, pdf.body.slice(0, 200));
    strict_1.default.equal(pdf.headers["content-type"], "application/pdf");
    strict_1.default.match(String(pdf.headers["content-disposition"]), /^attachment; filename=".*\.pdf"/);
    strict_1.default.equal(pdf.rawPayload.subarray(0, 5).toString(), "%PDF-");
    await app.close();
});
