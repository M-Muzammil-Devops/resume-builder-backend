import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { z } from "zod";
import { atsCheck, coverLetter, generateJsonOrNull, geminiConfigured, improveText, primaryModel, rewriteField, tailorForJob } from "../ai/gemini";
import { JD_MAX, JD_MIN, buildPrompt, cacheKeyFor, localTailor, tailorLines, validateAi, type TailorResult } from "../ai/jdTailor";
import { jobDescriptionRejection } from "../ats/engine";
import { cacheGet, cacheSet } from "../lib/redis";
import { prisma } from "../prisma";
import { AI_DAILY, aiPaidOnly, aiTierOf } from "../lib/aiAccess";
import type { ResumeDocument } from "../shared";

/** A3 "Tailor to a job": real Gemini runs per user per UTC day. Cached answers cost nothing, so they are free. */
export const JD_DAILY = AI_DAILY;
export const JD_PER_MINUTE = 4;
const JD_CACHE_TTL = 24 * 60 * 60;
const JD_DEADLINE_MS = 25_000;
const JD_KIND = "ai_jd_tailor";
const JD_HARD_MAX = 40_000;
const jdMinute = new Map<string, number[]>();
const jdBusy = new Set<string>();
const jdMemoryCache = new Map<string, { value: TailorResult; exp: number }>();

/** Sliding window: at most JD_PER_MINUTE AI-path requests in any 60 s; the next one is refused. */
export function jdMinuteLimited(userId: string, now = Date.now()): boolean {
  const list = (jdMinute.get(userId) ?? []).filter((t) => now - t < 60_000);
  if (list.length >= JD_PER_MINUTE) {
    jdMinute.set(userId, list);
    return true;
  }
  list.push(now);
  jdMinute.set(userId, list);
  if (jdMinute.size > 5000) jdMinute.clear();
  return false;
}
export function __resetJdLimits() {
  jdMinute.clear();
  jdBusy.clear();
}

function utcDayStart(now = new Date()) {
  return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate()));
}

/**
 * BUG-1854: the daily allowance lives in the database (UsageEvent rows), not in memory or Redis, so it survives
 * restarts and counts per user per UTC day. A run is reserved BEFORE Gemini is called (insert, then count) so two
 * requests cannot both slip under the cap; a run that does not produce an AI answer gives its row back.
 */
async function jdUsedToday(userId: string): Promise<number> {
  return prisma.usageEvent.count({ where: { kind: JD_KIND, userId, createdAt: { gte: utcDayStart() } } });
}
async function jdReserve(userId: string, cap: number): Promise<{ ok: true; id: string; used: number } | { ok: false; used: number }> {
  const row = await prisma.usageEvent.create({ data: { kind: JD_KIND, userId }, select: { id: true } });
  const used = await jdUsedToday(userId);
  if (used > cap) {
    await prisma.usageEvent.delete({ where: { id: row.id } }).catch(() => undefined);
    return { ok: false, used: used - 1 };
  }
  return { ok: true, id: row.id, used };
}
async function jdRelease(id: string) {
  await prisma.usageEvent.delete({ where: { id } }).catch(() => undefined);
}

async function jdCacheGet(key: string): Promise<TailorResult | null> {
  const mem = jdMemoryCache.get(key);
  if (mem && mem.exp > Date.now()) return mem.value;
  return cacheGet<TailorResult>(`ai:jd:res:${key}`);
}

async function jdCacheSet(key: string, value: TailorResult) {
  if (jdMemoryCache.size >= 200) jdMemoryCache.delete(jdMemoryCache.keys().next().value as string);
  jdMemoryCache.set(key, { value, exp: Date.now() + JD_CACHE_TTL * 1000 });
  await cacheSet(`ai:jd:res:${key}`, value, JD_CACHE_TTL);
}

const jdTailorBody = z.object({
  resumeId: z.string().min(1).max(64).regex(/^[\w-]+$/),
  jobDescription: z.string().max(JD_HARD_MAX),
  /** The editor's current (maybe unsaved) content of that same resume. */
  content: z
    .object({ sections: z.array(z.any()).max(40) })
    .passthrough()
    .optional(),
});

const aiHits = new Map<string, number[]>();

/** BUG-1400: per signed-in user (not per IP), per route group, per minute. */
export const AI_LIMIT_PER_MINUTE = 20;

/** Gives back the newest per-minute AI request of this caller (the call produced no change). */
export function refundRate(request: FastifyRequest) {
  const key = `${request.user?.userId || request.ip || "anon"}`;
  const recent = aiHits.get(key);
  if (recent?.length) recent.pop();
}

export function rateLimited(request: FastifyRequest, reply: FastifyReply, limit = AI_LIMIT_PER_MINUTE): boolean {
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

export async function aiRoutes(app: FastifyInstance) {
  // BUG-1400: every AI route needs a signed-in user (it will spend model credits).
  app.addHook("onRequest", async (request, reply) => {
    await app.authenticate(request, reply);
    if (reply.sent) return reply;
    // Free accounts get no AI at all: 402 AI_PAID_ONLY before any validation, cache or Gemini call. /ai/access only reports the tier.
    if (request.url.split("?")[0] === "/ai/access") return;
    const tier = await aiTierOf(request.user.userId, request.user.role);
    if (tier === "free") return aiPaidOnly(reply);
  });

  /** What the editor needs to show or lock the AI buttons. */
  app.get("/ai/access", async (request) => {
    const tier = await aiTierOf(request.user.userId, request.user.role);
    const dailyLimit = AI_DAILY[tier];
    // The daily count is the AI job-tailoring runs (UTC day). Free never runs AI, so it skips the query.
    const used = tier === "free" ? 0 : Math.min(dailyLimit, await jdUsedToday(request.user.userId));
    const next = utcDayStart();
    next.setUTCDate(next.getUTCDate() + 1);
    return { tier, paid: tier !== "free", dailyLimit, used, remaining: Math.max(0, dailyLimit - used), resetsAt: next.toISOString() };
  });

  /**
   * A3: Improve Text → Tailor to a job. Proposals only (the user accepts each one in the editor).
   * Owner-only resume, JD size + sanity checks, per-minute and daily caps (Free < Pro), 24 h cache
   * by JD + resume hash, hard deadline, local fallback on any AI error.
   */
  app.post("/ai/jd-tailor", { bodyLimit: 256_000 }, async (request, reply) => {
    const userId = request.user.userId;
    const parsed = jdTailorBody.safeParse(request.body ?? {});
    if (!parsed.success) {
      if (parsed.error.issues.some((i) => i.path[0] === "resumeId")) return reply.code(400).send({ error: "That resume id isn't valid. Reopen the resume from your dashboard and try again.", code: "BAD_RESUME_ID" });
      if (parsed.error.issues.some((i) => i.path[0] === "content")) return reply.code(400).send({ error: "This resume couldn't be read. Reload the editor and try again.", code: "BAD_CONTENT" });
      if (parsed.error.issues.some((i) => i.path[0] === "jobDescription" && i.code === "too_big")) return reply.code(413).send({ error: "That job description is far too long. Paste only the role, responsibilities and requirements (up to 12,000 characters).", code: "JD_TOO_LONG" });
      return reply.code(400).send({ error: "Paste a job description (up to 12,000 characters) and try again.", code: "JD_INVALID" });
    }
    const jd = parsed.data.jobDescription.replace(/\u0000/g, "").trim();
    if (jd.length < JD_MIN) return reply.code(422).send({ error: "Paste the full job description (at least a few lines).", code: "JD_SHORT" });
    if (jd.length > JD_MAX) {
      return reply.code(413).send({ error: `That job description is ${jd.length.toLocaleString("en-US")} characters. The limit is 12,000. Shorten it by ${(jd.length - JD_MAX).toLocaleString("en-US")} characters (the role, responsibilities and requirements are enough).`, code: "JD_TOO_LONG" });
    }
    const rejection = jobDescriptionRejection(jd);
    if (rejection) return reply.code(422).send({ error: rejection, code: "JD_REJECTED" });
    if (JSON.stringify(parsed.data.content ?? {}).length > 200_000) return reply.code(413).send({ error: "This resume is too large to tailor.", code: "RESUME_TOO_LARGE" });

    const row = await prisma.resume.findFirst({ where: { id: parsed.data.resumeId, userId }, select: { id: true, content: true } });
    if (!row) return reply.code(404).send({ error: "Resume not found", code: "NOT_FOUND" });
    if (jdBusy.has(userId)) return reply.code(429).send({ error: "Your last tailoring is still running. Wait for it to finish.", code: "JD_BUSY" });
    if (jdMinuteLimited(userId)) {
      reply.header("Retry-After", "60");
      return reply.code(429).send({ error: "Too many requests. Wait a minute and try again.", code: "JD_RATE" });
    }
    jdBusy.add(userId);
    try {
      const content: unknown = parsed.data.content ?? row.content;
      const local = localTailor(content, jd);
      const { lines, skills, headline } = tailorLines(content);
      const account = await prisma.user.findUnique({ where: { id: userId }, select: { plan: true } });
      const role = request.user.role;
      const tier = role === "admin" ? "admin" : role === "pro" || account?.plan === "PRO" ? "pro" : "free";
      const cap = JD_DAILY[tier];
      const left = async () => Math.max(0, cap - (await jdUsedToday(userId)));
      if (!geminiConfigured() || !lines.length) return { result: local, cached: false, remaining: await left(), limit: cap };

      const model = primaryModel();
      const key = cacheKeyFor(model, jd, lines, skills, headline);
      const hit = await jdCacheGet(key);
      // A cached answer is the same text we already paid for: no Gemini call, no run used. The UI says so.
      if (hit) return { result: { ...hit, scoreBefore: local.scoreBefore, matchedCount: local.matchedCount, keywordTotal: local.keywordTotal }, cached: true, remaining: await left(), limit: cap };

      const slot = await jdReserve(userId, cap);
      if (!slot.ok) {
        if (tier === "free") {
          return reply.code(402).send({ error: `You've used your ${cap} free AI tailorings for today. Upgrade to Pro for ${JD_DAILY.pro} a day, or try again tomorrow (UTC).`, code: "JD_DAILY_FREE", limit: cap, remaining: 0, result: local });
        }
        return reply.code(429).send({ error: `You've used all ${cap} AI tailorings for today. Try again tomorrow (UTC).`, code: "JD_DAILY", limit: cap, remaining: 0, result: local });
      }
      let result = local;
      try {
        const ai = await generateJsonOrNull(buildPrompt(jd, lines, skills, headline), { deadlineMs: JD_DEADLINE_MS, timeoutMs: 15_000, maxModels: 2, temperature: 0.3 });
        result = ai ? validateAi(content, jd, ai, local) : local;
      } catch {
        result = local;
      }
      if (result.source === "ai") {
        await jdCacheSet(key, result);
        return { result, cached: false, remaining: Math.max(0, cap - slot.used), limit: cap };
      }
      await jdRelease(slot.id);
      return { result, cached: false, remaining: await left(), limit: cap };
    } finally {
      jdBusy.delete(userId);
    }
  });

  app.post("/ai/improve", async (request, reply) => {
    if (rateLimited(request, reply)) return;
    const body = z.object({ resume: z.any() }).parse(request.body);
    const suggestions = await improveText(body.resume as ResumeDocument);
    return { suggestions };
  });

  app.post("/ai/rewrite", async (request, reply) => {
    if (rateLimited(request, reply)) return;
    const body = z
      .object({
        text: z.string().min(1).max(4000),
        mode: z.enum(["shorter", "longer", "improve", "grammar"]).default("shorter"),
        variant: z.number().int().min(0).max(3).optional(),
      })
      .parse(request.body);
    const r = await rewriteField(body.text, body.mode, body.variant ?? 0);
    // "Looks good already": no change made, so it does not use up one of the per-minute AI requests.
    if (r.unchanged) refundRate(request);
    return { text: r.text, unchanged: r.unchanged };
  });

  app.post("/ai/ats-check", async (request, reply) => {
    if (rateLimited(request, reply)) return;
    const body = z
      .object({ resume: z.any(), jobDescription: z.string().min(1).max(20000) })
      .parse(request.body);
    const result = await atsCheck(body.resume as ResumeDocument, body.jobDescription);
    return { result };
  });

  app.post("/ai/cover-letter", async (request, reply) => {
    if (rateLimited(request, reply)) return;
    const body = z
      .object({ resume: z.any(), jobDescription: z.string().optional() })
      .parse(request.body);
    const bodyText = await coverLetter(body.resume as ResumeDocument, body.jobDescription);
    return { body: bodyText };
  });

  app.post("/ai/tailor", async (request, reply) => {
    if (rateLimited(request, reply)) return;
    const body = z
      .object({ resume: z.any(), jobDescription: z.string().min(1).max(20000) })
      .parse(request.body);
    const advice = await tailorForJob(body.resume as ResumeDocument, body.jobDescription);
    return { advice };
  });
}
