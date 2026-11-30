import type { FastifyInstance } from "fastify";
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { pipeline } from "node:stream/promises";
import { z } from "zod";
import { prisma } from "../prisma";
import { adminGuard } from "../lib/adminAuth";
import { auditAdmin } from "../lib/adminAudit";
import { exportPlanOf } from "../lib/exportSettings";
import { getPdfToolSettings, savePdfToolSettings } from "../lib/pdfToolSettings";
import { OFFICE_EXT, PdfServerError, newJobDir, officeMagicOk, officeToPdf, protectPdf, removeJobDir, repairPdf, serverToolsReady, sniff, unlockPdf } from "../lib/pdfServer";
import { PDF_LIMIT_BOUNDS, PDF_TOOL_DEFS, PDF_TOOL_FEATURES, checkPdfTask, type PdfPlan } from "../shared/pdfTools";

const HOUR = 3_600_000;

/** Small in-memory guard so a script cannot hammer the usage endpoint (one process on the box). */
const hits = new Map<string, number[]>();
function tooFast(userId: string, perMinute = 60): boolean {
  const now = Date.now();
  const list = (hits.get(userId) ?? []).filter((t) => now - t < 60_000);
  list.push(now);
  hits.set(userId, list);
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
  if (check.reason === "hourly") {
    const oldest = await prisma.pdfToolEvent.findFirst({ where: { userId, tool, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
    retryAfter = oldest ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + HOUR - Date.now()) / 1000)) : 3600;
    reply.header("Retry-After", String(retryAfter));
  }
  return reply.code(check.reason === "hourly" ? 429 : 403).send({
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
async function reserveTask(userId: string, tool: string, since: Date, check: (used: number) => ReturnType<typeof checkPdfTask>, data: { files: number; bytes: number }) {
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pdf:" + userId + ":" + tool}))`;
    const used = await tx.pdfToolEvent.count({ where: { userId, tool, createdAt: { gte: since } } });
    const c = check(used);
    if (!c.ok) return { check: c, used, eventId: null as string | null };
    const ev = await tx.pdfToolEvent.create({ data: { userId, tool, ...data }, select: { id: true } });
    return { check: c, used, eventId: ev.id as string | null };
  });
}

const usageSchema = z.object({
  tool: z.string().min(1).max(40),
  files: z.array(z.object({ size: z.number().int().min(0).max(5 * 1024 * 1024 * 1024) })).min(1).max(500),
  feature: z.enum(PDF_TOOL_FEATURES).optional(),
});

/**
 * PDF Tools (user side). Browser tools never upload files: before a task runs the page asks
 * POST /pdf-tools/usage, which checks the plan limits (files per task, MB per file, tasks per hour)
 * server-side and records the task. A blocked task returns code PDF_LIMIT + upgrade hint.
 */
export async function pdfToolRoutes(app: FastifyInstance) {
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
    return {
      plan,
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

  app.post("/pdf-tools/usage", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    if (tooFast(userId)) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const parsed = usageSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid PDF task" });
    const { tool, files, feature } = parsed.data;
    if (PDF_TOOL_DEFS.find((t) => t.id === tool)?.kind === "server") return reply.code(400).send({ error: "This tool runs on the server: use /pdf-tools/run.", code: "PDF_SERVER_TOOL" });
    const [settings, plan] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role)]);
    const since = new Date(Date.now() - HOUR);
    const sizes = files.map((f) => f.size);
    const bytes = Math.min(2_000_000_000, sizes.reduce((a, b) => a + b, 0));
    const r = await reserveTask(userId, tool, since, (used) => checkPdfTask(settings, plan, tool, sizes, used, feature), { files: files.length, bytes });
    if (!r.check.ok) return sendBlocked(reply, r.check as Blocked, plan, userId, tool, since);
    const usedThisHour = r.used;
    const st = settings.tools[tool];
    const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
    return { ok: true, usedThisHour: usedThisHour + 1, perHour, remaining: perHour ? Math.max(0, perHour - usedThisHour - 1) : null };
  });

  /**
   * Server tools (qpdf / LibreOffice). One file per task, streamed to a private job folder, checked
   * against the plan (size, tasks per hour), processed, sent back, then deleted. A failed conversion
   * does not count toward the hourly limit.
   */
  app.post<{ Params: { tool: string } }>("/pdf-tools/run/:tool", { preHandler: [app.authenticate] }, async (request, reply) => {
    const userId = request.user.userId;
    const tool = request.params.tool;
    if (tooFast(userId, 20)) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const def = PDF_TOOL_DEFS.find((t) => t.id === tool);
    if (!def || def.kind !== "server") return reply.code(404).send({ error: "Unknown PDF tool.", code: "PDF_TOOL_UNKNOWN" });
    if (!request.isMultipart()) return reply.code(400).send({ error: "Upload a file.", code: "NO_FILE" });
    const ready = serverToolsReady();
    if (!(def.id === "word-to-pdf" || def.id === "excel-to-pdf" ? ready.office : ready.qpdf)) {
      return reply.code(503).send({ error: `${def.title} is not available on this server yet.`, code: "PDF_TOOL_UNAVAILABLE" });
    }
    const [settings, plan] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role)]);
    const since = new Date(Date.now() - HOUR);
    // BUG-1622: reserve the hourly slot (enabled, live, hourly) BEFORE reading the upload; the
    // `finally` below gives it back when the task fails or is rejected.
    const pre = await reserveTask(userId, tool, since, (used) => checkPdfTask(settings, plan, tool, [0], used), { files: 1, bytes: 0 });
    if (!pre.check.ok) return sendBlocked(reply, pre.check as Blocked, plan, userId, tool, since);
    const usedThisHour = pre.used;
    let eventId: string | null = pre.eventId;
    const st = settings.tools[tool];
    const maxMb = plan === "admin" ? 100 : (plan === "pro" ? st.pro : st.free).maxMb;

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
          fields[part.fieldname] = String(part.value ?? "").slice(0, 200);
        }
      }
      if (!input) throw new PdfServerError(400, "NO_FILE", "Choose a file to upload.");
      const size = truncated ? maxMb * 1024 * 1024 + 1 : (await fs.stat(input)).size;
      if (size === 0) throw new PdfServerError(422, "EMPTY_FILE", "The file is empty.");
      const check = checkPdfTask(settings, plan, tool, [size], usedThisHour);
      if (!check.ok) return sendBlocked(reply, check, plan, userId, tool, since);
      if (def.id === "word-to-pdf" || def.id === "excel-to-pdf") {
        if (!officeMagicOk(path.extname(input).slice(1), await sniff(input))) throw new PdfServerError(415, "UNSUPPORTED_FORMAT", "This file does not look like the type its name says.");
      }
      if (eventId) await prisma.pdfToolEvent.update({ where: { id: eventId }, data: { bytes: size } });

      let out: string;
      let note = "";
      if (def.id === "repair") out = await repairPdf(dir, input);
      else if (def.id === "protect") {
        const password = fields.password ?? "";
        if (password.length < 4) throw new PdfServerError(400, "BAD_PASSWORD", "Use a password with at least 4 characters.");
        out = await protectPdf(dir, input, {
          password,
          ownerPassword: fields.ownerPassword || undefined,
          allowPrint: fields.allowPrint !== "0",
          allowCopy: fields.allowCopy === "1",
          allowEdit: fields.allowEdit === "1",
        });
      } else if (def.id === "unlock") {
        const r = await unlockPdf(dir, input, fields.password ?? "");
        out = r.file;
        if (!r.wasLocked) note = "not-locked";
      } else out = await officeToPdf(dir, input);

      const base = path.parse(name).name.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 80) || "document";
      const suffix = def.id === "repair" ? "-repaired" : def.id === "protect" ? "-protected" : def.id === "unlock" ? "-unlocked" : "";
      const fileName = `${base}${suffix}.pdf`;
      const buf = await fs.readFile(out);
      const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
      reply
        .header("Content-Type", "application/pdf")
        .header("Content-Disposition", `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
        .header("Cache-Control", "no-store")
        .header("X-Pdf-Remaining", perHour ? String(Math.max(0, perHour - usedThisHour - 1)) : "unlimited");
      if (note) reply.header("X-Pdf-Note", note);
      eventId = null; // success: keep the event
      return reply.send(buf);
    } catch (err) {
      if (err instanceof PdfServerError) {
        if (err.status === 400 || err.status === 415 || err.status === 422) request.log.info({ tool, code: err.code }, "pdf server tool rejected");
        return reply.code(err.status).send({ error: err.message, code: err.code });
      }
      const e = err as { code?: string; statusCode?: number };
      if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.statusCode === 413) {
        return reply.code(403).send({ error: `Your plan allows files up to ${maxMb} MB for ${def.title}.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan, upgrade: plan === "free" });
      }
      throw err;
    } finally {
      if (eventId) await prisma.pdfToolEvent.delete({ where: { id: eventId } }).catch(() => undefined);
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

  async function usage24h() {
    const rows = await prisma.pdfToolEvent.groupBy({
      by: ["tool"],
      where: { createdAt: { gte: new Date(Date.now() - 24 * HOUR) } },
      _count: { _all: true },
    });
    return Object.fromEntries(rows.map((r) => [r.tool, r._count._all]));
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
    const before = await getPdfToolSettings(true);
    const settings = await savePdfToolSettings({ tools: { ...before.tools, ...parsed.data.tools }, features: { ...before.features, ...(parsed.data.features ?? {}) } });
    const changed = Object.keys(parsed.data.tools).filter((id) => JSON.stringify(before.tools[id]) !== JSON.stringify(settings.tools[id]));
    if (before.features.editTextProOnly !== settings.features.editTextProOnly) changed.push("features.editTextProOnly");
    await auditAdmin(request, "settings.pdfTools", "settings", "pdfTools", { changed });
    return { settings, catalog: PDF_TOOL_DEFS, usage24h: await usage24h() };
  });
}
