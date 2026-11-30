import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../prisma";
import { adminGuard } from "../lib/adminAuth";
import { auditAdmin } from "../lib/adminAudit";
import { exportPlanOf } from "../lib/exportSettings";
import { getPdfToolSettings, savePdfToolSettings } from "../lib/pdfToolSettings";
import { PDF_LIMIT_BOUNDS, PDF_TOOL_DEFS, checkPdfTask, type PdfPlan } from "../shared/pdfTools";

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

const usageSchema = z.object({
  tool: z.string().min(1).max(40),
  files: z.array(z.object({ size: z.number().int().min(0).max(5 * 1024 * 1024 * 1024) })).min(1).max(500),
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
    });
    const usedBy = new Map(used.map((u) => [u.tool, u._count._all]));
    return {
      plan,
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
    const { tool, files } = parsed.data;
    const [settings, plan] = await Promise.all([getPdfToolSettings(), planOf(userId, request.user.role)]);
    const since = new Date(Date.now() - HOUR);
    const usedThisHour = await prisma.pdfToolEvent.count({ where: { userId, tool, createdAt: { gte: since } } });
    const sizes = files.map((f) => f.size);
    const check = checkPdfTask(settings, plan, tool, sizes, usedThisHour);
    if (!check.ok) {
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
    const bytes = Math.min(2_000_000_000, sizes.reduce((a, b) => a + b, 0));
    await prisma.pdfToolEvent.create({ data: { userId, tool, files: files.length, bytes } });
    const st = settings.tools[tool];
    const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
    return { ok: true, usedThisHour: usedThisHour + 1, perHour, remaining: perHour ? Math.max(0, perHour - usedThisHour - 1) : null };
  });
}

const limitSchema = z.object({
  maxMb: z.number().int().min(PDF_LIMIT_BOUNDS.maxMb[0]).max(PDF_LIMIT_BOUNDS.maxMb[1]),
  maxFiles: z.number().int().min(PDF_LIMIT_BOUNDS.maxFiles[0]).max(PDF_LIMIT_BOUNDS.maxFiles[1]),
  perHour: z.number().int().min(PDF_LIMIT_BOUNDS.perHour[0]).max(PDF_LIMIT_BOUNDS.perHour[1]),
});
const settingsSchema = z.object({
  tools: z.record(z.string().max(40), z.object({ enabled: z.boolean(), free: limitSchema, pro: limitSchema })),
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
    const settings = await savePdfToolSettings({ tools: { ...before.tools, ...parsed.data.tools } });
    const changed = Object.keys(parsed.data.tools).filter((id) => JSON.stringify(before.tools[id]) !== JSON.stringify(settings.tools[id]));
    await auditAdmin(request, "settings.pdfTools", "settings", "pdfTools", { changed });
    return { settings, catalog: PDF_TOOL_DEFS, usage24h: await usage24h() };
  });
}
