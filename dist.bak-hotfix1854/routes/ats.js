"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.atsRoutes = atsRoutes;
const node_crypto_1 = require("node:crypto");
const zod_1 = require("zod");
const engine_1 = require("../ats/engine");
const advanced_1 = require("../ats/advanced");
const rewrite_1 = require("../ats/rewrite");
const gemini_1 = require("../ai/gemini");
const prisma_1 = require("../prisma");
const analyzeBody = zod_1.z
    .object({
    resumeId: zod_1.z.string().min(1).max(64).optional(),
    /** The editor's current (maybe unsaved) resume; falls back to the saved one. */
    resume: zod_1.z.object({ content: zod_1.z.any() }).passthrough().optional(),
    jobDescription: zod_1.z.string().max(20000).optional().nullable(),
    targetRole: zod_1.z.string().max(120).optional().nullable(),
})
    .refine((v) => v.resumeId || v.resume, "resumeId or resume is required");
const rewriteBody = zod_1.z.object({
    resumeId: zod_1.z.string().min(1).max(64),
    section: zod_1.z.enum(["header", "summary", "experience", "education", "skills", "projects", "general"]),
    text: zod_1.z.string().min(1).max(4000),
    jobDescription: zod_1.z.string().max(20000).optional().nullable(),
    issueTitle: zod_1.z.string().max(300).optional().nullable(),
});
/** Small per-user limiter so a stuck button cannot hammer Gemini. */
function limiter(perMinute) {
    const hits = new Map();
    return (key) => {
        const now = Date.now();
        const list = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
        list.push(now);
        hits.set(key, list);
        if (hits.size > 5000)
            hits.clear();
        return list.length > perMinute;
    };
}
const resumeSchema = zod_1.z.object({
    resume: zod_1.z.any(),
    platform: zod_1.z.enum(["indeed", "linkedin", "glassdoor"]).optional(),
});
const MAX_SECTIONS = 40;
const MAX_BODY_CHARS = 120_000;
/** Fast, local ATS parse — no Gemini, no heavy CPU. Optional auth for sync; FE can run locally.
 *  Batch 3: + POST /ats/analyze (4-layer Advanced ATS Checker) and POST /ats/rewrite (Fix with AI), both JWT. */
const KW_CACHE_MAX = 300;
const KW_CACHE_TTL_MS = 30 * 60_000;
const kwCache = new Map();
async function atsRoutes(app, opts = {}) {
    const db = (opts.db ?? prisma_1.prisma);
    const ai = opts.ai === undefined ? { rewrite: gemini_1.atsRewriteAi, keywords: gemini_1.atsKeywordsAi } : opts.ai;
    const analyzeLimited = limiter(60);
    const rewriteLimited = limiter(30);
    async function ownResume(userId, id) {
        return db.resume.findFirst({ where: { id, userId }, select: { id: true, content: true } });
    }
    app.post("/ats/analyze", { preHandler: [app.authenticate], bodyLimit: 512_000 }, async (request, reply) => {
        const userId = request.user.userId;
        if (analyzeLimited(userId))
            return reply.code(429).send({ error: "Too many checks. Wait a minute and try again." });
        const parsed = analyzeBody.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send({ error: "Send resumeId or resume, and an optional job description." });
        const input = parsed.data;
        let content = input.resume?.content;
        if (input.resumeId) {
            const row = await ownResume(userId, input.resumeId);
            if (!row)
                return reply.code(404).send({ error: "Resume not found" });
            content ??= row.content;
        }
        if (!content || typeof content !== "object" || !Array.isArray(content.sections)) {
            return reply.code(400).send({ error: "resume.content.sections required" });
        }
        if (content.sections.length > MAX_SECTIONS)
            return reply.code(400).send({ error: "Too many sections" });
        const jd = (input.jobDescription ?? "").trim();
        if (jd) {
            const rejection = (0, engine_1.jobDescriptionRejection)(jd);
            if (rejection)
                return reply.code(422).send({ error: rejection, code: "JD_REJECTED" });
        }
        let aiKeywords = null;
        if (jd && ai?.keywords) {
            // BUG-1837: the keyword list for one job description is cached, so a re-check after editing skips the AI call.
            const key = (0, node_crypto_1.createHash)("sha256").update(jd).digest("hex");
            const hit = kwCache.get(key);
            if (hit && hit.exp > Date.now()) {
                aiKeywords = hit.list;
            }
            else {
                try {
                    aiKeywords = await ai.keywords(jd);
                }
                catch {
                    aiKeywords = null;
                }
                if (aiKeywords) {
                    if (kwCache.size >= KW_CACHE_MAX)
                        kwCache.delete(kwCache.keys().next().value);
                    kwCache.set(key, { list: aiKeywords, exp: Date.now() + KW_CACHE_TTL_MS });
                }
            }
        }
        const result = (0, advanced_1.analyzeAdvancedAts)(content, { jobDescription: jd || null, targetRole: input.targetRole ?? null, aiKeywords });
        return { result };
    });
    app.post("/ats/rewrite", { preHandler: [app.authenticate], bodyLimit: 64_000 }, async (request, reply) => {
        const userId = request.user.userId;
        if (rewriteLimited(userId))
            return reply.code(429).send({ error: "Too many rewrites. Wait a minute and try again." });
        const parsed = rewriteBody.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send({ error: "Send resumeId, section and text." });
        const row = await ownResume(userId, parsed.data.resumeId);
        if (!row)
            return reply.code(404).send({ error: "Resume not found" });
        const role = (0, advanced_1.buildModel)(row.content).headline || null;
        const result = await (0, rewrite_1.rewriteForAts)({ ...parsed.data, role }, ai?.rewrite ?? null);
        return result;
    });
    app.post("/ats/preview", { bodyLimit: 256_000 }, async (request, reply) => {
        const raw = JSON.stringify(request.body ?? {});
        if (raw.length > MAX_BODY_CHARS) {
            return reply.code(413).send({ error: "Payload too large" });
        }
        const parsed = resumeSchema.safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: "Invalid resume payload" });
        }
        const doc = parsed.data.resume;
        if (!doc?.content?.sections || !Array.isArray(doc.content.sections)) {
            return reply.code(400).send({ error: "resume.content.sections required" });
        }
        if (doc.content.sections.length > MAX_SECTIONS) {
            return reply.code(400).send({ error: "Too many sections" });
        }
        if (parsed.data.platform) {
            return { result: (0, engine_1.analyzeAts)(doc, parsed.data.platform) };
        }
        return { results: (0, engine_1.analyzeAllAts)(doc) };
    });
}
