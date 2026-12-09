"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.AI_LIMIT_PER_MINUTE = exports.JD_DAILY = void 0;
exports.rateLimited = rateLimited;
exports.aiRoutes = aiRoutes;
const zod_1 = require("zod");
const gemini_1 = require("../ai/gemini");
const jdTailor_1 = require("../ai/jdTailor");
const engine_1 = require("../ats/engine");
const redis_1 = require("../lib/redis");
const prisma_1 = require("../prisma");
/** A3 "Tailor to a job": AI calls per user per day (cached answers are free). */
exports.JD_DAILY = { free: 3, pro: 30, admin: 100 };
const JD_PER_MINUTE = 4;
const JD_CACHE_TTL = 24 * 60 * 60;
const JD_DEADLINE_MS = 25_000;
const jdMinute = new Map();
const jdDayMemory = new Map();
const jdMemoryCache = new Map();
function jdMinuteLimited(userId) {
    const now = Date.now();
    const list = (jdMinute.get(userId) ?? []).filter((t) => now - t < 60_000);
    if (list.length >= JD_PER_MINUTE)
        return true;
    list.push(now);
    jdMinute.set(userId, list);
    if (jdMinute.size > 5000)
        jdMinute.clear();
    return false;
}
function jdDayKey(userId) {
    return `ai:jd:day:${new Date().toISOString().slice(0, 10)}:${userId}`;
}
/** AI runs used today (UTC day); Redis when on, else this process. Only successful AI answers count. */
async function jdDailyUsed(userId) {
    const key = jdDayKey(userId);
    const n = await (0, redis_1.cacheGet)(key);
    return Math.max(Number(n) || 0, jdDayMemory.get(key) ?? 0);
}
async function jdDailyCharge(userId) {
    const key = jdDayKey(userId);
    const n = await (0, redis_1.cacheIncr)(key, 2 * 24 * 60 * 60);
    if (jdDayMemory.size > 20000)
        jdDayMemory.clear();
    const next = n ?? (jdDayMemory.get(key) ?? 0) + 1;
    jdDayMemory.set(key, next);
    return next;
}
async function jdCacheGet(key) {
    const mem = jdMemoryCache.get(key);
    if (mem && mem.exp > Date.now())
        return mem.value;
    return (0, redis_1.cacheGet)(`ai:jd:res:${key}`);
}
async function jdCacheSet(key, value) {
    if (jdMemoryCache.size >= 200)
        jdMemoryCache.delete(jdMemoryCache.keys().next().value);
    jdMemoryCache.set(key, { value, exp: Date.now() + JD_CACHE_TTL * 1000 });
    await (0, redis_1.cacheSet)(`ai:jd:res:${key}`, value, JD_CACHE_TTL);
}
const jdTailorBody = zod_1.z.object({
    resumeId: zod_1.z.string().min(1).max(64).regex(/^[\w-]+$/),
    jobDescription: zod_1.z.string().max(jdTailor_1.JD_MAX),
    /** The editor's current (maybe unsaved) content of that same resume. */
    content: zod_1.z
        .object({ sections: zod_1.z.array(zod_1.z.any()).max(40) })
        .passthrough()
        .optional(),
});
const aiHits = new Map();
/** BUG-1400: per signed-in user (not per IP), per route group, per minute. */
exports.AI_LIMIT_PER_MINUTE = 20;
function rateLimited(request, reply, limit = exports.AI_LIMIT_PER_MINUTE) {
    const now = Date.now();
    const key = `${request.user?.userId || request.ip || "anon"}`;
    const recent = (aiHits.get(key) ?? []).filter((stamp) => now - stamp < 60_000);
    reply.header("X-RateLimit-Limit", String(limit));
    if (recent.length >= limit) {
        aiHits.set(key, recent);
        const retry = Math.max(1, Math.ceil((60_000 - (now - recent[0])) / 1000));
        reply.header("X-RateLimit-Remaining", "0").header("Retry-After", String(retry));
        reply.code(429).send({ error: "Too many AI requests. Wait a minute and try again." });
        return true;
    }
    recent.push(now);
    aiHits.set(key, recent);
    reply.header("X-RateLimit-Remaining", String(limit - recent.length));
    return false;
}
async function aiRoutes(app) {
    // BUG-1400: every AI route needs a signed-in user (it will spend model credits).
    app.addHook("onRequest", async (request, reply) => {
        await app.authenticate(request, reply);
        if (reply.sent)
            return reply;
    });
    /**
     * A3: Improve Text → Tailor to a job. Proposals only (the user accepts each one in the editor).
     * Owner-only resume, JD size + sanity checks, per-minute and daily caps (Free < Pro), 24 h cache
     * by JD + resume hash, hard deadline, local fallback on any AI error.
     */
    app.post("/ai/jd-tailor", { bodyLimit: 256_000 }, async (request, reply) => {
        const userId = request.user.userId;
        const parsed = jdTailorBody.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send({ error: "Paste a job description (up to 12,000 characters) and try again." });
        const jd = parsed.data.jobDescription.replace(/\u0000/g, "").trim();
        if (jd.length < jdTailor_1.JD_MIN)
            return reply.code(422).send({ error: "Paste the full job description (at least a few lines).", code: "JD_SHORT" });
        const rejection = (0, engine_1.jobDescriptionRejection)(jd);
        if (rejection)
            return reply.code(422).send({ error: rejection, code: "JD_REJECTED" });
        if (JSON.stringify(parsed.data.content ?? {}).length > 200_000)
            return reply.code(413).send({ error: "This resume is too large to tailor." });
        const row = await prisma_1.prisma.resume.findFirst({ where: { id: parsed.data.resumeId, userId }, select: { id: true, content: true } });
        if (!row)
            return reply.code(404).send({ error: "Resume not found" });
        if (jdMinuteLimited(userId)) {
            reply.header("Retry-After", "60");
            return reply.code(429).send({ error: "Too many requests. Wait a minute and try again." });
        }
        const content = parsed.data.content ?? row.content;
        const local = (0, jdTailor_1.localTailor)(content, jd);
        const { lines, skills, headline } = (0, jdTailor_1.tailorLines)(content);
        if (!(0, gemini_1.geminiConfigured)() || !lines.length)
            return { result: local, cached: false, remaining: null };
        const model = (0, gemini_1.primaryModel)();
        const key = (0, jdTailor_1.cacheKeyFor)(model, jd, lines, skills, headline);
        const hit = await jdCacheGet(key);
        if (hit)
            return { result: { ...hit, scoreBefore: local.scoreBefore, matchedCount: local.matchedCount, keywordTotal: local.keywordTotal }, cached: true, remaining: null };
        const account = await prisma_1.prisma.user.findUnique({ where: { id: userId }, select: { plan: true } });
        const role = request.user.role;
        const tier = role === "admin" ? "admin" : role === "pro" || account?.plan === "PRO" ? "pro" : "free";
        const cap = exports.JD_DAILY[tier];
        const used = await jdDailyUsed(userId);
        if (used >= cap) {
            if (tier === "free") {
                return reply.code(402).send({ error: `Free plan: ${cap} AI job tailorings a day. Upgrade to Pro for more, or try again tomorrow.`, code: "JD_DAILY_FREE", result: local });
            }
            return reply.code(429).send({ error: "You've reached today's AI limit. Try again tomorrow.", code: "JD_DAILY", result: local });
        }
        const ai = await (0, gemini_1.generateJsonOrNull)((0, jdTailor_1.buildPrompt)(jd, lines, skills, headline), { deadlineMs: JD_DEADLINE_MS, timeoutMs: 15_000, maxModels: 2, temperature: 0.3 });
        const result = ai ? (0, jdTailor_1.validateAi)(content, jd, ai, local) : local;
        let remaining = Math.max(0, cap - used);
        if (result.source === "ai") {
            await jdCacheSet(key, result);
            remaining = Math.max(0, cap - (await jdDailyCharge(userId)));
        }
        return { result, cached: false, remaining };
    });
    app.post("/ai/improve", async (request, reply) => {
        if (rateLimited(request, reply))
            return;
        const body = zod_1.z.object({ resume: zod_1.z.any() }).parse(request.body);
        const suggestions = await (0, gemini_1.improveText)(body.resume);
        return { suggestions };
    });
    app.post("/ai/rewrite", async (request, reply) => {
        if (rateLimited(request, reply))
            return;
        const body = zod_1.z
            .object({
            text: zod_1.z.string().min(1).max(4000),
            mode: zod_1.z.enum(["shorter", "longer", "improve", "grammar"]).default("shorter"),
            variant: zod_1.z.number().int().min(0).max(3).optional(),
        })
            .parse(request.body);
        const text = await (0, gemini_1.rewriteShorter)(body.text, body.mode, body.variant ?? 0);
        return { text };
    });
    app.post("/ai/ats-check", async (request, reply) => {
        if (rateLimited(request, reply))
            return;
        const body = zod_1.z
            .object({ resume: zod_1.z.any(), jobDescription: zod_1.z.string().min(1).max(20000) })
            .parse(request.body);
        const result = await (0, gemini_1.atsCheck)(body.resume, body.jobDescription);
        return { result };
    });
    app.post("/ai/cover-letter", async (request, reply) => {
        if (rateLimited(request, reply))
            return;
        const body = zod_1.z
            .object({ resume: zod_1.z.any(), jobDescription: zod_1.z.string().optional() })
            .parse(request.body);
        const bodyText = await (0, gemini_1.coverLetter)(body.resume, body.jobDescription);
        return { body: bodyText };
    });
    app.post("/ai/tailor", async (request, reply) => {
        if (rateLimited(request, reply))
            return;
        const body = zod_1.z
            .object({ resume: zod_1.z.any(), jobDescription: zod_1.z.string().min(1).max(20000) })
            .parse(request.body);
        const advice = await (0, gemini_1.tailorForJob)(body.resume, body.jobDescription);
        return { advice };
    });
}
