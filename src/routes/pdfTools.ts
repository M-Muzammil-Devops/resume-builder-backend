import type { FastifyInstance, FastifyReply, FastifyRequest } from "fastify";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { prisma } from "../prisma";
import { adminGuard } from "../lib/adminAuth";
import { hitLimit } from "../lib/loginGuard";
import { freeDailyTasks, guestCfg, guestEnabledFor, hashDevice, readDeviceCookie, recordGuestBytes, releaseGuestTask, spendGrant, takeGuestServerSlot, verifyGrant } from "../lib/pdfGuest";
import { auditAdmin } from "../lib/adminAudit";
import { exportPlanOf } from "../lib/exportSettings";
import { getPdfToolSettings, savePdfToolSettings } from "../lib/pdfToolSettings";
import { OFFICE_EXT, PDF_PASSWORD_MAX, PdfServerError, pdfPasswordTooLong, checkOutput, newJobDir, officeMagicOk, officeToPdf, protectPdf, removeJobDir, repairPdf, serverToolsReady, sniff, unlockPdf } from "../lib/pdfServer";
import { PdfSignError, signPdfDigital, userCertificate } from "../lib/pdfSign";
import { PDF_LIMIT_BOUNDS, PDF_TOOL_DEFS, PDF_TOOL_FEATURES, PRO_MAX_FILES, checkPdfTask, type PdfPlan } from "../shared/pdfTools";

const HOUR = 3_600_000;

/** Small in-memory guard so a script cannot hammer the usage endpoint (one process on the box). */
const hits = new Map<string, number[]>();
/** Per user and per route (one busy route must not block another, e.g. a refund or digital signing). */
function tooFast(userId: string, perMinute = 60, route = "usage"): boolean {
  const now = Date.now();
  const key = `${route}:${userId}`;
  const list = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(key, list);
  if (hits.size > 5000) for (const [k, v] of hits) if (!v.some((t) => now - t < 60_000)) hits.delete(k);
  return list.length > perMinute;
}

async function planOf(userId: string, role?: string): Promise<PdfPlan> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, plan: true } });
  return exportPlanOf(u?.role ?? role, u?.plan);
}

type Reply = import("fastify").FastifyReply;
type Blocked = Exclude<ReturnType<typeof checkPdfTask>, { ok: true }>;

/** Same JSON for a blocked task on every route: code PDF_LIMIT (+ upgrade hint) or PDF_TOOL_UNAVAILABLE. */
async function sendBlocked(reply: Reply, check: Blocked, plan: PdfPlan, userId: string, tool: string, since: Date) {
  if (check.reason === "unknown") return reply.code(404).send({ error: check.message, code: "PDF_TOOL_UNKNOWN" });
  if (check.reason === "not_live" || check.reason === "disabled") {
    return reply.code(403).send({ error: check.message, code: "PDF_TOOL_UNAVAILABLE" });
  }
  let retryAfter: number | undefined;
  if (check.reason === "daily") {
    const oldest = await prisma.pdfToolEvent.findFirst({ where: { userId, createdAt: { gte: new Date(Date.now() - 24 * HOUR) }, NOT: [{ tool: { endsWith: FAILED } }, { tool: DIGITAL_SIGN }] }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    retryAfter = oldest ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + 24 * HOUR - Date.now()) / 1000)) : 3600;
    reply.header("Retry-After", String(retryAfter));
  }
  if (check.reason === "hourly") {
    const oldest = await prisma.pdfToolEvent.findFirst({ where: { userId, tool, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    retryAfter = oldest ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + HOUR - Date.now()) / 1000)) : 3600;
    reply.header("Retry-After", String(retryAfter));
  }
  return reply.code(check.reason === "hourly" || check.reason === "daily" ? 429 : 403).send({
    error: check.message,
    code: "PDF_LIMIT",
    reason: check.reason,
    limit: check.limit,
    plan,
    upgrade: plan === "free",
    ...(retryAfter ? { retryAfter } : {}),
  });
}

/**
 * BUG-1622 / BUG-1629: count + check + record in ONE transaction, serialised per user and tool with a
 * Postgres advisory lock, so parallel requests cannot all see "2 of 3 used". The reserved event
 * is deleted again by the caller when the task fails.
 */
async function reserveTask(userId: string, tool: string, since: Date, check: (used: number) => ReturnType<typeof checkPdfTask>, data: { files: number; bytes: number }, dailyCap = 0) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pdf:" + userId + ":" + tool}))`;
    // Free accounts: tasks per rolling 24 h across ALL tools. Its own lock key so the per-tool lock above stays cheap.
    if (dailyCap > 0) {
      await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pdfday:" + userId}))`;
    }
    const used = await tx.pdfToolEvent.count({ where: { userId, tool, createdAt: { gte: since } } });
    const c = check(used);
    if (!c.ok) return { check: c, used, eventId: null as string | null };
    if (dailyCap > 0) {
      const day = await tx.pdfToolEvent.count({ where: { userId, createdAt: { gte: new Date(Date.now() - 24 * HOUR) }, NOT: [{ tool: { endsWith: FAILED } }, { tool: DIGITAL_SIGN }] } });
      if (day >= dailyCap) {
        return { check: { ok: false as const, reason: "daily" as const, limit: dailyCap, message: `You've used your ${dailyCap} free tasks for today. Pro has no daily limit.` } as ReturnType<typeof checkPdfTask>, used, eventId: null as string | null };
      }
    }
    const ev = await tx.pdfToolEvent.create({ data: { userId, tool, ...data }, select: { id: true } });
    return { check: c, used, eventId: ev.id as string | null };
  });
}

const FAILED = ":failed";
/** BUG-1735: event name for a digital signature (own hourly count, same limit as Sign PDF). */
const DIGITAL_SIGN = "sign:digital";
const FAILED_PER_HOUR = 5;

const usageSchema = z.object({
  tool: z.string().min(1).max(40),
  files: z.array(z.object({ size: z.number().int().min(0).max(5 * 1024 * 1024 * 1024) })).min(1).max(500),
  feature: z.enum(PDF_TOOL_FEATURES).optional(),
});

/** Signed-out caller of POST /pdf-tools/run/:tool: the verified upload grant (spent inside the handler). */
type GuestRun = { eventId: string; deviceHash: string; ip: string };
const guestRuns = new WeakMap<FastifyRequest, GuestRun>();

/**
 * PDF Tools (user side). Browser tools never upload files: before a task runs the page asks
 * POST /pdf-tools/usage, which checks the plan limits (files per task, MB per file, tasks per hour)
 * server-side and records the task. A blocked task returns code PDF_LIMIT + upgrade hint.
 */
export async function pdfToolRoutes(app: FastifyInstance) {
  /**
   * Run route auth: a signed-in user (Bearer token, unchanged) OR, only while guest mode is on, a signed-out visitor
   * holding a valid upload grant from POST /pdf-tools/guest/start (HMAC token, bound to this device cookie and this tool).
   */
  async function runAuth(request: FastifyRequest<{ Params: { tool: string } }>, reply: FastifyReply) {
    if (request.headers.authorization) return app.authenticate(request, reply);
    const deny = (code: string, error: string, status = 401) => reply.code(status).send({ error, code });
    if (!guestEnabledFor(request)) return deny("UNAUTHORIZED", "Unauthorized");
    const grant = verifyGrant(typeof request.headers["x-pdf-grant"] === "string" ? (request.headers["x-pdf-grant"] as string) : undefined);
    const device = readDeviceCookie(request.headers.cookie);
    if (!grant || !device || hashDevice(device) !== grant.d || grant.t !== request.params.tool) {
      return deny("GUEST_GRANT_INVALID", "Start the task again from the tool page (the link expired).", 403);
    }
    if (hitLimit(`pdfg:run:${request.ip}`, 60, HOUR)) return reply.code(429).header("Retry-After", "300").send({ error: "Too many requests. Please try again later.", code: "RATE_LIMITED" });
    guestRuns.set(request, { eventId: grant.e, deviceHash: grant.d, ip: request.ip });
  }

  // BUG-1754: plan limits and on/off states are never cached by browsers or proxies
  app.addHook("onSend", async (_request, reply, payload) => {
    if (!reply.getHeader("cache-control")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  /**
   * BUG-1517: public on/off state of every tool (no sign-in), for the static /tools pages and the
   * tool screens. The run routes refuse a switched-off tool on their own (PDF_TOOL_UNAVAILABLE).
   */
  app.get("/pdf-tools/status", async (request) => {
    const settings = await getPdfToolSettings();
    return {
      // `guest`: signed-out visitors may use the tools (PDF_GUEST_ENABLED + Turnstile secret); the pages then link to the public tool page instead of login.
      guest: guestEnabledFor(request),
      tools: Object.fromEntries(PDF_TOOL_DEFS.map((t) => [t.id, { live: t.live, enabled: Boolean(settings.tools[t.id]?.enabled) }])),
    };
  });

  app.get("/pdf-tools/limits", { preHandler: [app.authenticate] }, async (request) => {
    const userId = request.user.userId;
    const [settings, plan] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role)]);
    const used = await prisma.pdfToolEvent.groupBy({
      by: ["tool"],
      where: { userId, createdAt: { gte: new Date(Date.now() - HOUR) } },
      _count: { _all: true },
      _min: { createdAt: true },
    });
    const usedBy = new Map(used.map((u) => [u.tool, u._count._all]));
    // BUG-1519: seconds until the oldest task of the hour drops out (the popup shows the wait time).
    const now = Date.now();
    const resetBy = new Map(used.map((u) => [u.tool, u._min.createdAt ? Math.max(1, Math.ceil((u._min.createdAt.getTime() + HOUR - now) / 1000)) : 0]));
    const editTextProOnly = settings.features.editTextProOnly;
    // Free accounts: tasks used in the rolling 24 h across all tools (the daily cap), for the "x of 20 left today" line.
    const dailyCap = plan === "free" ? freeDailyTasks() : 0;
    let daily: { limit: number; used: number; resetInSec: number } | undefined;
    if (dailyCap > 0) {
      const dayWhere = { userId, createdAt: { gte: new Date(Date.now() - 24 * HOUR) }, NOT: [{ tool: { endsWith: FAILED } }, { tool: DIGITAL_SIGN }] };
      const [dayUsed, dayOldest] = await Promise.all([prisma.pdfToolEvent.count({ where: dayWhere }), prisma.pdfToolEvent.findFirst({ where: dayWhere, orderBy: { createdAt: "asc" }, select: { createdAt: true } })]);
      daily = { limit: dailyCap, used: dayUsed, resetInSec: dayOldest ? Math.max(1, Math.ceil((dayOldest.createdAt.getTime() + 24 * HOUR - now) / 1000)) : 0 };
    }
    return {
      plan,
      ...(daily ? { daily } : {}),
      features: { editText: { proOnly: editTextProOnly, allowed: !editTextProOnly || plan !== "free" } },
      tools: Object.fromEntries(
        PDF_TOOL_DEFS.map((t) => {
          const st = settings.tools[t.id];
          const lim = plan === "pro" ? st.pro : st.free;
          return [
            t.id,
            {
              live: t.live,
              enabled: st.enabled,
              multi: t.multi,
              // Admin: no caps (0 = unlimited for perHour; a large MB/file cap keeps the browser safe).
              maxMb: plan === "admin" ? 500 : lim.maxMb,
              maxFiles: plan === "admin" ? (t.multi ? 500 : 1) : lim.maxFiles,
              perHour: plan === "admin" ? 0 : lim.perHour,
              usedThisHour: usedBy.get(t.id) ?? 0,
              resetInSec: resetBy.get(t.id) ?? 0,
              kind: t.kind,
              pro: { maxMb: st.pro.maxMb, maxFiles: st.pro.maxFiles, perHour: st.pro.perHour },
            },
          ];
        })
      ),
    };
  });

  /**
   * Task history for the signed-in user: WHAT was done and when (tool, number of files, size). No file name and no
   * content is stored anywhere, so there is nothing to re-download; the page says so.
   */
  app.get("/pdf-tools/history", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId, 30, "history")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const rows = await prisma.pdfToolEvent.findMany({
      where: { userId, NOT: [{ tool: { endsWith: FAILED } }] },
      orderBy: { createdAt: "desc" },
      take: 30,
      select: { id: true, tool: true, files: true, bytes: true, createdAt: true },
    });
    const title = (id: string) => (id === DIGITAL_SIGN ? "Digital signature" : PDF_TOOL_DEFS.find((t) => t.id === id)?.title ?? id);
    return { items: rows.map((r) => ({ id: r.id, tool: r.tool, title: title(r.tool), files: r.files, bytes: r.bytes, at: r.createdAt.toISOString() })) };
  });

  app.post("/pdf-tools/usage", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId, 60, "usage")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const parsed = usageSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid PDF task" });
    const { tool, files, feature } = parsed.data;
    if (PDF_TOOL_DEFS.find((t) => t.id === tool)?.kind === "server") return reply.code(400).send({ error: "This tool runs on the server: use /pdf-tools/run.", code: "PDF_SERVER_TOOL" });
    const [settings, plan] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role)]);
    const since = new Date(Date.now() - HOUR);
    const sizes = files.map((f) => f.size);
    const bytes = Math.min(2_000_000_000, sizes.reduce((a, b) => a + b, 0));
    const r = await reserveTask(userId, tool, since, (used) => checkPdfTask(settings, plan, tool, sizes, used, feature), { files: files.length, bytes }, plan === "free" ? freeDailyTasks() : 0);
    if (!r.check.ok) return sendBlocked(reply, r.check as Blocked, plan, userId, tool, since);
    const usedThisHour = r.used;
    const st = settings.tools[tool];
    const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
    return { ok: true, taskId: r.eventId, usedThisHour: usedThisHour + 1, perHour, remaining: perHour ? Math.max(0, perHour - usedThisHour - 1) : null };
  });

  /**
   * BUG-1646: a browser task that failed (bad input, the worker threw) gives its hourly slot back.
   * The event is kept as "<tool>:failed" (so it no longer counts for the tool). Only the owner's own
   * task, within 10 minutes, and at most FAILED_PER_HOUR per user per hour, so it cannot be used to
   * run tasks without limits.
   */
  app.post<{ Params: { id: string } }>("/pdf-tools/usage/:id/failed", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId, 60, "refund")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const id = String(request.params.id || "").slice(0, 64);
    const ev = await prisma.pdfToolEvent.findFirst({ where: { id, userId }, select: { id: true, tool: true, createdAt: true } });
    if (!ev || ev.tool.endsWith(FAILED)) return reply.code(404).send({ error: "Task not found.", code: "PDF_TASK_UNKNOWN" });
    if (Date.now() - ev.createdAt.getTime() > 10 * 60_000) return reply.code(409).send({ error: "This task can no longer be given back.", code: "PDF_TASK_OLD" });
    const failed = await prisma.pdfToolEvent.count({ where: { userId, tool: { endsWith: FAILED }, createdAt: { gte: new Date(Date.now() - HOUR) } } });
    if (failed >= FAILED_PER_HOUR) return reply.code(429).send({ error: "Too many failed tasks this hour; this one still counts.", code: "PDF_TASK_REFUND_LIMIT" });
    await prisma.pdfToolEvent.update({ where: { id: ev.id }, data: { tool: `${ev.tool}${FAILED}`.slice(0, 64) } });
    return { ok: true };
  });

  /**
   * BUG-1665: certificate-based signature (self-signed, PAdES) for a PDF the user just signed in
   * Sign PDF. Runs on the server with the caller's OWN key only; the visual signing in the browser
   * already counted the Sign task; BUG-1735: the digital signature is counted too ("sign:digital", the Sign hourly limit).
   * The upload is kept in memory only (Sign PDF's size limit) and never stored.
   */
  app.post("/pdf-tools/sign/digital", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId, 10, "sign")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    if (!request.isMultipart()) return reply.code(400).send({ error: "Upload a file.", code: "NO_FILE" });
    const [settings, plan, user] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role), prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })]);
    if (!user) return reply.code(401).send({ error: "Sign in again.", code: "UNAUTHORIZED" });
    const st = settings.tools.sign;
    // BUG-1770: switched off means off for admins too, with the same reply as /usage and /run/:tool
    if (!st?.enabled) return reply.code(403).send({ error: "Sign PDF is turned off right now.", code: "PDF_TOOL_UNAVAILABLE" });
    const maxMb = plan === "admin" ? 100 : (plan === "pro" ? st.pro : st.free).maxMb;
    // BUG-1735: each digital signature counts as a task ("sign:digital") with the Sign tool's hourly limit,
    // reserved before the upload is read; a signature that fails gives its slot back.
    const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
    const since = new Date(Date.now() - HOUR);
    const r = await reserveTask(userId, DIGITAL_SIGN, since, (used) => (perHour && used >= perHour ? { ok: false as const, reason: "hourly" as const, limit: perHour, message: `Your ${plan === "pro" ? "Pro" : "Free"} plan allows ${perHour} digital signatures per hour.` } : { ok: true as const }) as ReturnType<typeof checkPdfTask>, { files: 1, bytes: 0 });
    if (!r.check.ok) return sendBlocked(reply, r.check as Blocked, plan, userId, DIGITAL_SIGN, since);
    const giveBack = () => (r.eventId ? prisma.pdfToolEvent.delete({ where: { id: r.eventId } }).catch(() => undefined) : undefined);
    let pdf: Buffer | null = null;
    const fields: Record<string, string> = {};
    for await (const part of request.parts({ limits: { fileSize: maxMb * 1024 * 1024 + 1, files: 1, fields: 4, fieldSize: 200 } })) {
      if (part.type === "file") {
        pdf = await part.toBuffer().catch(() => null);
        if (!pdf || part.file.truncated) {
          await giveBack();
          return reply.code(413).send({ error: `The file is larger than ${maxMb} MB.`, code: "PDF_LIMIT", reason: "file_size" });
        }
      } else fields[part.fieldname] = String(part.value ?? "").slice(0, 200);
    }
    if (!pdf?.length) {
      await giveBack();
      return reply.code(400).send({ error: "Choose a file to upload.", code: "NO_FILE" });
    }
    try {
      const out = await signPdfDigital(userId, { name: user.name || user.email, email: user.email }, pdf, { reason: fields.reason, location: fields.location });
      if (r.eventId) await prisma.pdfToolEvent.update({ where: { id: r.eventId }, data: { bytes: Math.min(2_000_000_000, pdf.length) } }).catch(() => undefined);
      return reply.header("Content-Type", "application/pdf").header("Cache-Control", "no-store").send(out);
    } catch (err) {
      await giveBack();
      if (err instanceof PdfSignError) return reply.code(err.status).send({ error: err.message, code: err.code });
      request.log.error({ err: String(err).slice(0, 200) }, "digital sign failed");
      return reply.code(500).send({ error: "The PDF could not be signed. Try again.", code: "SIGN_FAILED" });
    }
  });

  /** BUG-1665: the caller's PUBLIC self-signed certificate (to check the fingerprint or trust it). Never the key. */
  app.get("/pdf-tools/sign/certificate", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId, 60, "cert")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const user = await prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
    if (!user) return reply.code(401).send({ error: "Sign in again.", code: "UNAUTHORIZED" });
    const c = await userCertificate(userId, { name: user.name || user.email, email: user.email });
    return reply.header("Cache-Control", "no-store").send(c);
  });

  /**
   * Server tools (qpdf / LibreOffice). One file per task, streamed to a private job folder, checked
   * against the plan (size, tasks per hour), processed, sent back, then deleted. A failed conversion
   * does not count toward the hourly limit.
   */
  app.post<{ Params: { tool: string } }>("/pdf-tools/run/:tool", { preHandler: [runAuth] }, async (request, reply) => {
    const guest = guestRuns.get(request) ?? null;
    const userId = guest ? `guest:${guest.deviceHash}` : request.user.userId;
    const tool = request.params.tool;
    if (tooFast(userId, guest ? 10 : 20, "run")) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const def = PDF_TOOL_DEFS.find((t) => t.id === tool);
    if (!def || def.kind !== "server") return reply.code(404).send({ error: "Unknown PDF tool.", code: "PDF_TOOL_UNKNOWN" });
    if (!request.isMultipart()) return reply.code(400).send({ error: "Upload a file.", code: "NO_FILE" });
    const ready = serverToolsReady();
    if (!(def.id === "word-to-pdf" || def.id === "excel-to-pdf" ? ready.office : ready.qpdf)) {
      return reply.code(503).send({ error: `${def.title} is not available on this server yet.`, code: "PDF_TOOL_UNAVAILABLE" });
    }
    const [settings, plan] = await Promise.all([getPdfToolSettings(), guest ? Promise.resolve("free" as PdfPlan) : planOf(userId, request.user.role)]);
    const since = new Date(Date.now() - HOUR);
    // BUG-1622: reserve the hourly slot (enabled, live, hourly) BEFORE reading the upload; the
    // `finally` below gives it back when the task fails or is rejected.
    // Guests: the daily slot was reserved by /pdf-tools/guest/start (its grant is spent below); only on/off + live are checked here.
    const pre = guest
      ? { check: checkPdfTask(settings, "free", tool, [0], 0), used: 0, eventId: null as string | null }
      : await reserveTask(userId, tool, since, (used) => checkPdfTask(settings, plan, tool, [0], used), { files: 1, bytes: 0 }, plan === "free" ? freeDailyTasks() : 0);
    if (!pre.check.ok) return sendBlocked(reply, pre.check as Blocked, plan, userId, tool, since);
    const usedThisHour = pre.used;
    let eventId: string | null = pre.eventId;
    const st = settings.tools[tool];
    const maxMb = guest ? Math.min(guestCfg().maxMb, st.free.maxMb) : plan === "admin" ? 100 : (plan === "pro" ? st.pro : st.free).maxMb;

    // Guests: refuse an obviously too big body from its headers (no bytes read), keep guests to their share of the
    // converter (so signed-in users are not starved), then spend the single-use grant.
    let releaseSlot: (() => void) | null = null;
    let guestRefund = false;
    if (guest) {
      const declared = Number(request.headers["content-length"] || 0);
      if (declared > maxMb * 1024 * 1024 + 256 * 1024) {
        return reply.header("Connection", "close").code(403).send({ error: `Without an account, files can be up to ${maxMb} MB. A free account allows bigger files.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan: "guest", upgrade: false, signup: true });
      }
      releaseSlot = takeGuestServerSlot();
      if (!releaseSlot) {
        reply.header("Retry-After", "30");
        return reply.code(503).send({ error: "The converter is busy right now. Please try again in a minute.", code: "PDF_BUSY" });
      }
      if (!(await spendGrant(guest.eventId, guest.deviceHash, tool))) {
        releaseSlot();
        return reply.code(403).send({ error: "Start the task again from the tool page (the link was already used).", code: "GUEST_GRANT_USED" });
      }
      guestRefund = true; // given back below unless the task succeeded or the visitor's own file was the problem
    }

    let dir = "";
    try {
      dir = await newJobDir();
      const fields: Record<string, string> = {};
      let input = "";
      let name = "";
      let truncated = false;
      const parts = request.parts({ limits: { fileSize: maxMb * 1024 * 1024 + 1, files: 1, fields: 8, fieldSize: 300 } });
      for await (const part of parts) {
        if (part.type === "file") {
          if (input || part.fieldname !== "file") {
            part.file.resume();
            continue;
          }
          name = (part.filename || "file").replace(/[\\/\u0000-\u001f]/g, "").slice(-120) || "file";
          const ext = path.extname(name).slice(1).toLowerCase();
          const allowed = def.id === "word-to-pdf" || def.id === "excel-to-pdf" ? OFFICE_EXT[def.id] : ["pdf"];
          if (!allowed.includes(ext)) {
            part.file.resume();
            throw new PdfServerError(415, "UNSUPPORTED_FORMAT", `Choose a ${allowed.map((e) => "." + e).join(", ")} file.`);
          }
          input = path.join(dir, `input.${ext}`);
          await pipeline(part.file, createWriteStream(input, { mode: 0o600 }));
          truncated = part.file.truncated;
        } else {
          // BUG-1627: keep enough to notice an over-long password instead of cutting it silently
          fields[part.fieldname] = String(part.value ?? "").slice(0, 1024);
        }
      }
      if (!input) throw new PdfServerError(400, "NO_FILE", "Choose a file to upload.");
      const size = truncated ? maxMb * 1024 * 1024 + 1 : (await fs.stat(input)).size;
      if (size === 0) throw new PdfServerError(422, "EMPTY_FILE", "The file is empty.");
      // Guests have their own (lower) size cap; the plan check below only knows the Free plan's cap.
      if (guest && size > maxMb * 1024 * 1024) {
        guestRefund = false;
        return reply.code(403).send({ error: `Without an account, files can be up to ${maxMb} MB. A free account allows bigger files.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan: "guest", upgrade: false, signup: true });
      }
      const check = checkPdfTask(settings, plan, tool, [size], usedThisHour);
      if (!check.ok) {
        if (guest) guestRefund = false;
        return sendBlocked(reply, check, plan, userId, tool, since);
      }
      if (def.id === "word-to-pdf" || def.id === "excel-to-pdf") {
        if (!officeMagicOk(path.extname(input).slice(1), await sniff(input))) throw new PdfServerError(415, "UNSUPPORTED_FORMAT", "This file does not look like the type its name says.");
      }
      if (eventId) await prisma.pdfToolEvent.update({ where: { id: eventId }, data: { bytes: size } });
      if (guest) await recordGuestBytes(guest.eventId, guest.deviceHash, size);

      let out: string;
      let note = "";
      if (def.id === "repair") out = await repairPdf(dir, input);
      else if (def.id === "protect") {
        const password = fields.password ?? "";
        if (password.length < 4) throw new PdfServerError(400, "BAD_PASSWORD", "Use a password with at least 4 characters.");
        if (pdfPasswordTooLong(password) || pdfPasswordTooLong(fields.ownerPassword ?? "")) throw new PdfServerError(400, "BAD_PASSWORD", `Use a shorter password: at most ${PDF_PASSWORD_MAX} bytes (${PDF_PASSWORD_MAX} English characters, about 60 Urdu letters).`);
        if (fields.ownerPassword && fields.ownerPassword.length < 4) throw new PdfServerError(400, "BAD_PASSWORD", "Use a permissions password with at least 4 characters.");
        if (fields.ownerPassword && fields.ownerPassword === password) throw new PdfServerError(400, "BAD_PASSWORD", "The permissions password must be different from the open password.");
        out = await protectPdf(dir, input, {
          password,
          ownerPassword: fields.ownerPassword || undefined,
          allowPrint: fields.allowPrint !== "0",
          allowCopy: fields.allowCopy === "1",
          allowEdit: fields.allowEdit === "1",
          allowComments: fields.allowComments === undefined ? undefined : fields.allowComments === "1",
          allowForms: fields.allowForms === undefined ? undefined : fields.allowForms === "1",
          allowAssemble: fields.allowAssemble === undefined ? undefined : fields.allowAssemble === "1",
        });
      } else if (def.id === "unlock") {
        const r = await unlockPdf(dir, input, fields.password ?? "");
        out = r.file;
        if (!r.wasLocked) note = "not-locked";
      } else out = await officeToPdf(dir, input);

      const base = path.parse(name).name.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 80) || "document";
      const suffix = def.id === "repair" ? "-repaired" : def.id === "protect" ? "-protected" : def.id === "unlock" ? "-unlocked" : "";
      const fileName = `${base}${suffix}.pdf`;
      // BUG-1624: size-capped and streamed (not held in memory). The open handle keeps the data
      // readable after `finally` removes the job folder.
      const outSize = await checkOutput(out);
      const fh = await fs.open(out, "r");
      const body = fh.createReadStream();
      const perHour = guest || plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
      reply
        .header("Content-Type", "application/pdf")
        .header("Content-Disposition", `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header("Cache-Control", "no-store")
        .header("X-Pdf-Remaining", perHour ? String(Math.max(0, perHour - usedThisHour - 1)) : "unlimited");
      if (note) reply.header("X-Pdf-Note", note);
      reply.header("Content-Length", String(outSize));
      eventId = null; // success: keep the event
      guestRefund = false; // success: the guest task stays counted
      return reply.send(body);
    } catch (err) {
      if (err instanceof PdfServerError) {
        if (err.status === 400 || err.status === 415 || err.status === 422) {
          request.log.info({ tool, code: err.code }, "pdf server tool rejected");
          guestRefund = false; // the visitor's own file or password was the problem: a guest slot is NOT given back (no free retries)
        }
        return reply.code(err.status).send({ error: err.message, code: err.code });
      }
      const e = err as { code?: string; statusCode?: number };
      if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.statusCode === 413) {
        guestRefund = false;
        if (guest) return reply.code(403).send({ error: `Without an account, files can be up to ${maxMb} MB. A free account allows bigger files.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan: "guest", upgrade: false, signup: true });
        return reply.code(403).send({ error: `Your plan allows files up to ${maxMb} MB for ${def.title}.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan, upgrade: plan === "free" });
      }
      throw err;
    } finally {
      if (eventId) await prisma.pdfToolEvent.delete({ where: { id: eventId } }).catch(() => undefined);
      if (guest && guestRefund) await releaseGuestTask(guest.eventId, guest.deviceHash);
      releaseSlot?.();
      if (dir) await removeJobDir(dir);
    }
  });
}

const limitSchema = z.object({
  maxMb: z.number().int().min(PDF_LIMIT_BOUNDS.maxMb[0]).max(PDF_LIMIT_BOUNDS.maxMb[1]),
  maxFiles: z.number().int().min(PDF_LIMIT_BOUNDS.maxFiles[0]).max(PDF_LIMIT_BOUNDS.maxFiles[1]),
  perHour: z.number().int().min(PDF_LIMIT_BOUNDS.perHour[0]).max(PDF_LIMIT_BOUNDS.perHour[1]),
});
const settingsSchema = z.object({
  tools: z.record(z.string().max(40), z.object({ enabled: z.boolean(), free: limitSchema, pro: limitSchema })).default({}),
  features: z.object({ editTextProOnly: z.boolean() }).partial().optional(),
});

/** Admin Settings > PDF Tools limits (mounted under /admin; read = console access, write = System). */
export async function adminPdfToolRoutes(app: FastifyInstance) {
  app.addHook("onRequest", adminGuard(app));
  // BUG-1754: the admin view always shows what is saved (no cached GET after a save)
  app.addHook("onSend", async (_request, reply, payload) => {
    if (!reply.getHeader("cache-control")) reply.header("Cache-Control", "no-store");
    return payload;
  });

  async function usage24h() {
    const rows = await prisma.pdfToolEvent.groupBy({
      by: ["tool"],
      where: { createdAt: { gte: new Date(Date.now() - 24 * HOUR) } },
      _count: { _all: true },
    });
    return Object.fromEntries(rows.filter((r) => !r.tool.endsWith(FAILED)).map((r) => [r.tool, r._count._all]));
  }

  app.get("/settings/pdf-tools", async () => ({
    settings: await getPdfToolSettings(true),
    catalog: PDF_TOOL_DEFS,
    usage24h: await usage24h(),
  }));

  app.put("/settings/pdf-tools", async (request, reply) => {
    const parsed = settingsSchema.safeParse(request.body);
    if (!parsed.success) {
      const issue = parsed.error.issues[0];
      return reply.code(400).send({ error: `${issue?.path.join(".") || "settings"}: ${issue?.message || "invalid value"}` });
    }
    const unknown = Object.keys(parsed.data.tools).filter((id) => !PDF_TOOL_DEFS.some((t) => t.id === id));
    if (unknown.length) return reply.code(400).send({ error: `Unknown tool: ${unknown[0]}` });
    // BUG-1753: Pro files per task is capped (the owner's decision); say so instead of lowering it silently
    const over = Object.entries(parsed.data.tools).find(([id, t]) => PDF_TOOL_DEFS.find((d) => d.id === id)?.multi && t.pro.maxFiles > PRO_MAX_FILES);
    if (over) return reply.code(400).send({ error: `${PDF_TOOL_DEFS.find((d) => d.id === over[0])?.title}: Pro files per task can be at most ${PRO_MAX_FILES}.` });
    const before = await getPdfToolSettings(true);
    const settings = await savePdfToolSettings({ tools: { ...before.tools, ...parsed.data.tools }, features: { ...before.features, ...(parsed.data.features ?? {}) } });
    const changed = Object.keys(parsed.data.tools).filter((id) => JSON.stringify(before.tools[id]) !== JSON.stringify(settings.tools[id]));
    if (before.features.editTextProOnly !== settings.features.editTextProOnly) changed.push("features.editTextProOnly");
    await auditAdmin(request, "settings.pdfTools", "settings", "pdfTools", { changed });
    return { settings, catalog: PDF_TOOL_DEFS, usage24h: await usage24h() };
  });
}
