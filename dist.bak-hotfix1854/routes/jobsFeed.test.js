"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const fastify_1 = __importDefault(require("fastify"));
const jwt_1 = __importDefault(require("@fastify/jwt"));
const jobs_1 = require("./jobs");
const feed_1 = require("../jobs/feed");
const feed_fixture_1 = require("../jobs/feed.fixture");
const advanced_fixture_1 = require("../ats/advanced.fixture");
function fakeDb(liveJobs) {
    const resumes = [
        { id: "r1", userId: "u1", title: "DevOps CV", content: advanced_fixture_1.STRONG_RESUME, isComplete: true, updatedAt: new Date("2026-11-20") },
        { id: "r2", userId: "u1", title: "Old draft", content: advanced_fixture_1.WEAK_RESUME, isComplete: false, updatedAt: new Date("2026-11-27") },
        { id: "r3", userId: "u2", title: "Theirs", content: advanced_fixture_1.STRONG_RESUME, isComplete: true, updatedAt: new Date() },
    ];
    const extraJobs = [
        { id: "cat1", source: "catalog", title: "Demo Job", company: "Demo", department: "Engineering", applyUrl: "https://demo", keywords: [], niceKeywords: [] },
    ];
    const apps = [];
    let n = 0;
    const allJobs = () => [...liveJobs(), ...extraJobs];
    const matches = (row, where = {}) => Object.entries(where).every(([k, v]) => {
        if (k === "userId_jobId")
            return row.userId === v.userId && row.jobId === v.jobId;
        if (k === "applications")
            return apps.some((a) => a.jobId === row.id && matches(a, v.some));
        if (v && typeof v === "object" && "in" in v)
            return v.in.includes(row[k]);
        return row[k] === v;
    });
    const withInclude = (row, include) => {
        if (!row)
            return null;
        const out = { ...row };
        if (include?.job)
            out.job = allJobs().find((j) => j.id === row.jobId) ?? null;
        if (include?.resume) {
            const r = resumes.find((x) => x.id === row.resumeId);
            out.resume = r ? { id: r.id, title: r.title } : null;
        }
        return out;
    };
    const pick = (row, select) => !row ? null : select ? Object.fromEntries(Object.keys(select).map((k) => [k, row[k]])) : { ...row };
    const db = {
        resume: {
            findFirst: async ({ where, select }) => pick(resumes.find((r) => matches(r, where)), select),
            findMany: async ({ where, select }) => resumes.filter((r) => matches(r, where)).sort((a, b) => b.updatedAt - a.updatedAt).map((r) => pick(r, select)),
        },
        job: {
            findUnique: async ({ where }) => allJobs().find((j) => j.id === where.id) ?? null,
            findFirst: async ({ where }) => allJobs().find((j) => matches(j, where)) ?? null,
            create: async ({ data }) => {
                const row = { id: `cj${++n}`, ...data };
                extraJobs.push(row);
                return row;
            },
            update: async ({ where, data }) => Object.assign(extraJobs.find((j) => j.id === where.id), data),
            delete: async ({ where }) => extraJobs.splice(extraJobs.findIndex((j) => j.id === where.id), 1)[0],
        },
        jobApplication: {
            findMany: async ({ where, select, include }) => apps.filter((a) => matches(a, where)).map((a) => (select ? pick(a, select) : withInclude(a, include))),
            findFirst: async ({ where, select, include }) => {
                const a = apps.find((x) => matches(x, where));
                return select ? pick(a, select) : withInclude(a, include);
            },
            findUnique: async ({ where }) => withInclude(apps.find((x) => matches(x, where))),
            create: async ({ data, include }) => {
                const row = { id: `a${++n}`, createdAt: new Date(), updatedAt: new Date(), notes: null, resumeId: null, atsMatch: null, appliedAt: null, followUpAt: null, ...data };
                apps.push(row);
                return withInclude(row, include);
            },
            upsert: async ({ where, create, update, include }) => {
                const ex = apps.find((x) => matches(x, where));
                if (ex) {
                    Object.assign(ex, update, { updatedAt: new Date() });
                    return withInclude(ex, include);
                }
                return db.jobApplication.create({ data: create, include });
            },
            update: async ({ where, data, include }) => {
                const ex = apps.find((x) => x.id === where.id);
                Object.assign(ex, data, { updatedAt: new Date() });
                return withInclude(ex, include);
            },
            delete: async ({ where }) => apps.splice(apps.findIndex((a) => a.id === where.id), 1)[0],
            count: async ({ where }) => apps.filter((a) => matches(a, where)).length,
        },
    };
    return { db: db, apps, extraJobs };
}
async function build() {
    const mem = (0, feed_fixture_1.memoryStore)();
    const { impl, calls } = (0, feed_fixture_1.mockFetch)(feed_fixture_1.LIVE_ROUTES);
    const feed = new feed_1.JobFeedService({ store: mem.store, fetch: impl, env: {} });
    const fake = fakeDb(() => [...mem.jobs.values()]);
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
    await app.register(jobs_1.jobRoutes, { db: fake.db, feed });
    const auth = (userId) => ({ authorization: `Bearer ${app.jwt.sign({ userId, email: `${userId}@x.y`, role: "user" })}` });
    return { app, auth, fake, calls, feed };
}
(0, node_test_1.default)("jobs API: 401 without a token on feed, refresh and tracker routes", async () => {
    const { app } = await build();
    for (const [method, url] of [
        ["GET", "/jobs/feed"], ["GET", "/jobs/feed/x"], ["POST", "/jobs/refresh"], ["GET", "/tracker"],
        ["POST", "/tracker"], ["POST", "/tracker/apply"], ["PATCH", "/tracker/x"], ["DELETE", "/tracker/x"],
    ]) {
        const res = await app.inject({ method, url, payload: method === "GET" || method === "DELETE" ? undefined : {} });
        strict_1.default.equal(res.statusCode, 401, `${method} ${url}`);
    }
});
(0, node_test_1.default)("GET /jobs/feed: live jobs with ATS match %, filters, sort, pagination, resume ownership", async () => {
    const { app, auth, calls } = await build();
    const res = await app.inject({ method: "GET", url: "/jobs/feed", headers: auth("u1") });
    strict_1.default.equal(res.statusCode, 200);
    const body = res.json();
    strict_1.default.equal(calls.length, 3);
    strict_1.default.equal(body.total, 4);
    strict_1.default.equal(body.resume.id, "r1", "defaults to the newest finalized resume");
    strict_1.default.equal(body.sort, "match");
    strict_1.default.ok(body.jobs.every((j) => j.applyUrl.startsWith("https://") && ["remoteok", "arbeitnow", "remotive"].includes(j.source)));
    strict_1.default.ok(!body.jobs.some((j) => j.title === "Demo Job"), "no seeded / fake jobs in the feed");
    const scores = body.jobs.map((j) => j.match.score);
    strict_1.default.deepEqual(scores, [...scores].sort((a, b) => b - a), "sorted by match");
    const top = body.jobs[0];
    strict_1.default.match(top.title, /DevOps|Platform/);
    strict_1.default.ok(top.match.score >= 60, String(top.match.score));
    strict_1.default.ok(top.match.matched.length > 0);
    strict_1.default.equal(body.status.total, 4);
    strict_1.default.deepEqual(body.sources.map((s) => s.source), ["remoteok", "arbeitnow", "remotive"]);
    const weak = (await app.inject({ method: "GET", url: "/jobs/feed?resumeId=r2", headers: auth("u1") })).json();
    const strongDev = body.jobs.find((j) => j.title === "Senior DevOps Engineer").match.score;
    const weakDev = weak.jobs.find((j) => j.title === "Senior DevOps Engineer").match.score;
    strict_1.default.ok(weakDev < strongDev, `${weakDev} < ${strongDev}`);
    const f = (await app.inject({ method: "GET", url: "/jobs/feed?q=engineer&remote=true&sort=newest&pageSize=1&page=2", headers: auth("u1") })).json();
    strict_1.default.equal(f.pageSize, 1);
    strict_1.default.equal(f.page, 2);
    strict_1.default.equal(f.total, 2, "remote engineer jobs: DevOps (RemoteOK) + Frontend (Remotive)");
    strict_1.default.equal(f.jobs[0].title, "Frontend Engineer", "newest first: page 2 is the older one");
    const src = (await app.inject({ method: "GET", url: "/jobs/feed?source=arbeitnow&location=berlin", headers: auth("u1") })).json();
    strict_1.default.deepEqual(src.jobs.map((j) => j.company), ["Fiskaly GmbH"]);
    strict_1.default.equal((await app.inject({ method: "GET", url: "/jobs/feed?resumeId=r3", headers: auth("u1") })).statusCode, 404, "someone else's resume");
    strict_1.default.equal((await app.inject({ method: "GET", url: "/jobs/feed?sort=bogus", headers: auth("u1") })).statusCode, 400);
    const none = (await app.inject({ method: "GET", url: "/jobs/feed", headers: auth("u9") })).json();
    strict_1.default.equal(none.resume, null);
    strict_1.default.equal(none.jobs[0].match, null, "no resume -> no match %");
    strict_1.default.equal(none.sort, "newest");
    const detail = (await app.inject({ method: "GET", url: `/jobs/feed/${top.id}`, headers: auth("u1") })).json();
    strict_1.default.ok(detail.job.description.length > top.snippet.length - 5);
    strict_1.default.ok(Array.isArray(detail.job.match.missing));
    strict_1.default.equal(detail.tracked, null);
    strict_1.default.equal((await app.inject({ method: "GET", url: "/jobs/feed/nope", headers: auth("u1") })).statusCode, 404);
});
(0, node_test_1.default)("Save to Tracker + Apply & Track persist with resume and ATS match; tracker CRUD and ownership", async () => {
    const { app, auth, fake } = await build();
    const feed = (await app.inject({ method: "GET", url: "/jobs/feed", headers: auth("u1") })).json();
    const job = feed.jobs[0];
    const saved = await app.inject({ method: "POST", url: "/tracker", headers: auth("u1"), payload: { jobId: job.id, stage: "saved", resumeId: "r1" } });
    strict_1.default.equal(saved.statusCode, 200);
    const a = saved.json().application;
    strict_1.default.equal(a.stage, "shortlist", "UI 'Saved' is stored as the legacy shortlist stage");
    strict_1.default.equal(a.resumeId, "r1");
    strict_1.default.equal(a.atsMatch, job.match.score, "server-side match equals the feed's");
    strict_1.default.equal(a.appliedAt, null);
    strict_1.default.equal(saved.json().created, true);
    const applied = await app.inject({ method: "POST", url: "/tracker/apply", headers: auth("u1"), payload: { jobId: job.id, resumeId: "r1" } });
    strict_1.default.equal(applied.statusCode, 200);
    strict_1.default.equal(applied.json().application.id, a.id, "same tracker row is updated, not duplicated");
    strict_1.default.equal(applied.json().application.stage, "applied");
    strict_1.default.ok(applied.json().application.appliedAt instanceof Date || typeof applied.json().application.appliedAt === "string");
    strict_1.default.equal(applied.json().applyUrl, job.applyUrl);
    strict_1.default.equal(fake.apps.length, 1);
    const list = (await app.inject({ method: "GET", url: "/tracker", headers: auth("u1") })).json();
    strict_1.default.equal(list.applications.length, 1);
    strict_1.default.equal(list.applications[0].job.title, job.title);
    strict_1.default.deepEqual(list.applications[0].resume, { id: "r1", title: "DevOps CV" });
    const fresh = (await app.inject({ method: "GET", url: "/jobs/feed", headers: auth("u1") })).json();
    strict_1.default.deepEqual(fresh.tracked[job.id], { id: a.id, stage: "applied" });
    const patch = await app.inject({
        method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"),
        payload: { stage: "interview", notes: "Call with Sam on Monday", followUpAt: "2026-12-02" },
    });
    strict_1.default.equal(patch.statusCode, 200);
    const p = patch.json().application;
    strict_1.default.equal(p.stage, "interview");
    strict_1.default.equal(p.notes, "Call with Sam on Monday");
    strict_1.default.equal(new Date(p.followUpAt).toISOString(), "2026-12-02T00:00:00.000Z");
    // Applying again later never downgrades an interview.
    const again = (await app.inject({ method: "POST", url: "/tracker/apply", headers: auth("u1"), payload: { jobId: job.id } })).json();
    strict_1.default.equal(again.application.stage, "interview");
    for (const stage of ["offer", "rejected", "saved"]) {
        const r = await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"), payload: { stage } });
        strict_1.default.equal(r.statusCode, 200, stage);
    }
    strict_1.default.equal((await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"), payload: { stage: "hired!" } })).statusCode, 400);
    strict_1.default.equal((await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"), payload: { followUpAt: "soon" } })).statusCode, 400);
    const relink = await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"), payload: { resumeId: "r2" } });
    strict_1.default.equal(relink.json().application.resume.id, "r2");
    strict_1.default.ok(relink.json().application.atsMatch < a.atsMatch, "match recomputed for the weaker resume");
    strict_1.default.equal((await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u1"), payload: { resumeId: "r3" } })).statusCode, 404);
    // Another user cannot see, edit, or delete it, nor use someone else's resume.
    strict_1.default.equal((await app.inject({ method: "GET", url: "/tracker", headers: auth("u2") })).json().applications.length, 0);
    strict_1.default.equal((await app.inject({ method: "PATCH", url: `/tracker/${a.id}`, headers: auth("u2"), payload: { stage: "offer" } })).statusCode, 404);
    strict_1.default.equal((await app.inject({ method: "DELETE", url: `/tracker/${a.id}`, headers: auth("u2") })).statusCode, 404);
    strict_1.default.equal((await app.inject({ method: "POST", url: "/tracker", headers: auth("u2"), payload: { jobId: job.id, resumeId: "r1" } })).statusCode, 404);
    strict_1.default.equal((await app.inject({ method: "POST", url: "/tracker/apply", headers: auth("u1"), payload: { jobId: "missing" } })).statusCode, 404);
    strict_1.default.equal((await app.inject({ method: "POST", url: "/tracker", headers: auth("u1"), payload: {} })).statusCode, 400);
    strict_1.default.equal((await app.inject({ method: "DELETE", url: `/tracker/${a.id}`, headers: auth("u1") })).statusCode, 200);
    strict_1.default.equal(fake.apps.length, 0);
});
(0, node_test_1.default)("custom tracker cards stay private; legacy GET /jobs lists only live jobs; refresh endpoint", async () => {
    const { app, auth, calls } = await build();
    const c = await app.inject({ method: "POST", url: "/tracker/custom", headers: auth("u1"), payload: { title: "Ops Lead", company: "Local Co", stage: "applied" } });
    strict_1.default.equal(c.statusCode, 200);
    const custom = c.json().application;
    strict_1.default.equal(custom.job.source, "custom");
    strict_1.default.ok(custom.appliedAt);
    strict_1.default.equal((await app.inject({ method: "GET", url: `/jobs/${custom.jobId}` })).statusCode, 404, "custom card not public");
    strict_1.default.equal((await app.inject({ method: "POST", url: "/tracker", headers: auth("u2"), payload: { jobId: custom.jobId } })).statusCode, 404);
    const legacy = (await app.inject({ method: "GET", url: "/jobs?search=engineer" })).json();
    strict_1.default.ok(legacy.jobs.length >= 2);
    strict_1.default.ok(legacy.jobs.every((j) => j.source !== "catalog" && j.source !== "custom" && j.applyUrl.startsWith("https://")));
    const r = await app.inject({ method: "POST", url: "/jobs/refresh", headers: auth("u1") });
    strict_1.default.equal(r.statusCode, 200);
    strict_1.default.equal(r.json().providers.length, 5);
    const before = calls.length;
    await app.inject({ method: "POST", url: "/jobs/refresh", headers: auth("u1") });
    strict_1.default.equal(calls.length, before, "refresh right after a fetch does not hit the providers again");
    for (let i = 0; i < 6; i += 1)
        await app.inject({ method: "POST", url: "/jobs/refresh", headers: auth("u3") });
    strict_1.default.equal((await app.inject({ method: "POST", url: "/jobs/refresh", headers: auth("u3") })).statusCode, 429);
});
