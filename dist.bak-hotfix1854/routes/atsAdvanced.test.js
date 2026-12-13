"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const fastify_1 = __importDefault(require("fastify"));
const jwt_1 = __importDefault(require("@fastify/jwt"));
const ats_1 = require("./ats");
const advanced_fixture_1 = require("../ats/advanced.fixture");
function fakeDb() {
    const rows = [
        { id: "r1", userId: "u1", content: advanced_fixture_1.STRONG_RESUME },
        { id: "r2", userId: "u1", content: advanced_fixture_1.WEAK_RESUME },
        { id: "r3", userId: "u2", content: advanced_fixture_1.STRONG_RESUME },
    ];
    return {
        resume: {
            findFirst: async ({ where }) => {
                const r = rows.find((x) => x.id === where.id && x.userId === where.userId);
                return r ? { id: r.id, content: r.content } : null;
            },
        },
    };
}
async function build(ai = null) {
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
    await app.register(ats_1.atsRoutes, { db: fakeDb(), ai });
    const auth = (userId) => ({ authorization: `Bearer ${app.jwt.sign({ userId, email: `${userId}@x.y`, role: "user" })}` });
    return { app, auth };
}
(0, node_test_1.default)("POST /ats/analyze and /ats/rewrite need a login (401)", async () => {
    const { app } = await build();
    const a = await app.inject({ method: "POST", url: "/ats/analyze", payload: { resumeId: "r1" } });
    strict_1.default.equal(a.statusCode, 401);
    const r = await app.inject({ method: "POST", url: "/ats/rewrite", payload: { resumeId: "r1", section: "experience", text: "Worked on things" } });
    strict_1.default.equal(r.statusCode, 401);
    const bad = await app.inject({ method: "POST", url: "/ats/analyze", headers: { authorization: "Bearer nope" }, payload: { resumeId: "r1" } });
    strict_1.default.equal(bad.statusCode, 401);
    await app.close();
});
(0, node_test_1.default)("analyze: saved resume by id, the editor's unsaved resume, and 404 for another user's resume", async () => {
    const { app, auth } = await build();
    const saved = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: { resumeId: "r1", jobDescription: advanced_fixture_1.DEVOPS_JD } });
    strict_1.default.equal(saved.statusCode, 200);
    const result = saved.json().result;
    strict_1.default.equal(result.version, 2);
    strict_1.default.equal(result.score, result.layers.reduce((a, l) => a + l.score, 0));
    strict_1.default.equal(result.keywords.mode, "jd");
    strict_1.default.equal(result.boards.length, 5);
    strict_1.default.match(result.plainTextPreview, /^SARA MALIK\n/);
    const live = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: { resumeId: "r1", resume: { content: advanced_fixture_1.WEAK_RESUME } } });
    strict_1.default.equal(live.statusCode, 200);
    strict_1.default.ok(live.json().result.score < result.score, "body resume (unsaved edits) wins over the saved copy");
    const noId = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: { resume: { content: advanced_fixture_1.STRONG_RESUME } } });
    strict_1.default.equal(noId.statusCode, 200);
    strict_1.default.equal(noId.json().result.keywords.mode, "role");
    const other = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: { resumeId: "r3" } });
    strict_1.default.equal(other.statusCode, 404);
    const empty = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: {} });
    strict_1.default.equal(empty.statusCode, 400);
    const notJd = await app.inject({ method: "POST", url: "/ats/analyze", headers: auth("u1"), payload: { resumeId: "r1", jobDescription: "hello hello hello" } });
    strict_1.default.equal(notJd.statusCode, 422);
    strict_1.default.equal(notJd.json().code, "JD_REJECTED");
    await app.close();
});
(0, node_test_1.default)("optional AI keywords are merged only when they really appear in the JD", async () => {
    const { app, auth } = await build({ rewrite: null, keywords: async () => ["Incident management", "Quantum knitting"] });
    const res = await app.inject({
        method: "POST",
        url: "/ats/analyze",
        headers: auth("u1"),
        payload: { resumeId: "r1", jobDescription: `${advanced_fixture_1.DEVOPS_JD}\n- Incident management and on-call` },
    });
    const kw = res.json().result.keywords;
    strict_1.default.equal(kw.aiEnhanced, true);
    strict_1.default.ok([...kw.matched, ...kw.missing].includes("Incident Management"));
    strict_1.default.ok(![...kw.matched, ...kw.missing].some((k) => /quantum/i.test(k)));
    await app.close();
});
(0, node_test_1.default)("rewrite: deterministic fallback without Gemini, AI text when available, 404 / 400 guards", async () => {
    const plain = await build(null);
    const res = await plain.app.inject({
        method: "POST",
        url: "/ats/rewrite",
        headers: plain.auth("u1"),
        payload: { resumeId: "r2", section: "experience", text: "Responsible for managing the website", issueTitle: 'Weak phrase "responsible for"' },
    });
    strict_1.default.equal(res.statusCode, 200);
    strict_1.default.equal(res.json().source, "rule");
    strict_1.default.equal(res.json().text, "Managed the website, improving [key metric] by [X]%");
    strict_1.default.ok(res.json().changes.length >= 1);
    const other = await plain.app.inject({ method: "POST", url: "/ats/rewrite", headers: plain.auth("u1"), payload: { resumeId: "r3", section: "summary", text: "x" } });
    strict_1.default.equal(other.statusCode, 404);
    const bad = await plain.app.inject({ method: "POST", url: "/ats/rewrite", headers: plain.auth("u1"), payload: { resumeId: "r1", section: "nope", text: "x" } });
    strict_1.default.equal(bad.statusCode, 400);
    await plain.app.close();
    let prompt = "";
    const smart = await build({
        rewrite: async (p) => {
            prompt = p;
            return "Rebuilt the company website, lifting conversions by [X%]";
        },
        keywords: null,
    });
    const ai = await smart.app.inject({
        method: "POST",
        url: "/ats/rewrite",
        headers: smart.auth("u1"),
        payload: { resumeId: "r1", section: "experience", text: "Worked on the website", jobDescription: advanced_fixture_1.DEVOPS_JD },
    });
    strict_1.default.equal(ai.json().source, "ai");
    strict_1.default.equal(ai.json().text, "Rebuilt the company website, lifting conversions by [X%]");
    strict_1.default.match(prompt, /Target role: Senior DevOps Engineer/);
    strict_1.default.match(prompt, /Original:\nWorked on the website/);
    await smart.app.close();
});
(0, node_test_1.default)("legacy POST /ats/preview keeps working unchanged (no login, platform results)", async () => {
    const { app } = await build();
    const doc = { content: advanced_fixture_1.STRONG_RESUME, design: { columnLayout: "single" } };
    const all = await app.inject({ method: "POST", url: "/ats/preview", payload: { resume: doc } });
    strict_1.default.equal(all.statusCode, 200);
    strict_1.default.deepEqual(all.json().results.map((r) => r.platform), ["indeed", "linkedin", "glassdoor"]);
    const one = await app.inject({ method: "POST", url: "/ats/preview", payload: { resume: doc, platform: "indeed" } });
    strict_1.default.equal(one.json().result.platform, "indeed");
    await app.close();
});
