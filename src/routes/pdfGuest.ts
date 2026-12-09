import type { FastifyInstance } from "fastify";
import { z } from "zod";
import { prisma } from "../prisma";
import { hitLimit } from "../lib/loginGuard";
import { getPdfToolSettings } from "../lib/pdfToolSettings";
import { guestCfg, guestEnabledFor, guestFrom, hashIp, qaAllowed, qaSetCookie, qaTokenMatches, guestUsage, purgeGuestEvents, releaseGuestTask, reserveGuestTask, signGrant, verifyTurnstile, TURNSTILE_TEST_SITE_KEY, qaExpiresAt } from "../lib/pdfGuest";
import { PDF_TOOL_DEFS, PDF_TOOL_FEATURES } from "../shared/pdfTools";

const HOUR = 3_600_000;
const MB = 1024 * 1024;

const startSchema = z.object({
  tool: z.string().min(1).max(40),
  files: z.array(z.object({ size: z.number().int().min(0).max(5 * 1024 * 1024 * 1024) })).min(1).max(500),
  feature: z.enum(PDF_TOOL_FEATURES).optional(),
  turnstileToken: z.string().max(2048).optional(),
});

/**
 * Signed-out PDF tools. Everything here is a no-op (404-free: it answers `enabled:false`) until
 * PDF_GUEST_ENABLED=1 and TURNSTILE_SECRET_KEY are both set, so the code can ship dark.
 * Replies are never cached. Only hashes of the IP and device cookie are stored.
 */
export async function pdfGuestRoutes(app: FastifyInstance) {
  app.addHook("onSend", async (_request, reply, payload) => {
    reply.header("Cache-Control", "no-store");
    return payload;
  });

  // Housekeeping: guest rows are only needed for 24 h; keep 3 days, purge hourly (cheap indexed delete).
  let timer: NodeJS.Timeout | undefined;
  app.addHook("onReady", async () => {
    timer = setInterval(() => void purgeGuestEvents().catch(() => undefined), HOUR);
    timer.unref();
    void purgeGuestEvents().catch(() => undefined);
  });
  app.addHook("onClose", async () => {
    if (timer) clearInterval(timer);
  });


  /** QA preview: open this link once in a browser (…/pdf-tools/guest/qa?k=<token>) to switch guest mode on for that browser only. */
  app.get("/pdf-tools/guest/qa", async (request, reply) => {
    if (hitLimit(`pdfg:qa:${request.ip}`, 20, HOUR)) return reply.code(429).send({ error: "Too many requests.", code: "RATE_LIMITED" });
    const k = (request.query as { k?: unknown } | undefined)?.k;
    if (!qaTokenMatches(k) || !guestCfg().turnstileSecret) return reply.code(404).send({ error: "Not found" });
    qaSetCookie(reply);
    const until = new Date(Math.min(Date.now() + 12 * HOUR, qaExpiresAt())).toISOString();
    return { ok: true, qa: true, until, note: "Guest PDF tools (with the Turnstile test key) are on for this browser until the time above (max 12 hours, never past the QA token expiry)." };
  });

  /** Same shape as GET /pdf-tools/limits (plan "guest") plus the daily counter. `{ enabled: false }` while the feature is off. */
  app.get("/pdf-tools/guest/limits", async (request, reply) => {
    const cfg = guestCfg();
    if (!guestEnabledFor(request)) return { enabled: false };
    const ip = request.ip || "unknown";
    if (hitLimit(`pdfg:limits:${ip}`, 120, HOUR)) return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
    const guest = guestFrom(request, reply);
    const [settings, usage] = await Promise.all([getPdfToolSettings(), guestUsage(guest)]);
    return {
      enabled: true,
      // Only for QA requests while the public flag is still off: lets QA confirm the visitor IP is the real one (not a Cloudflare address).
      // QA only (valid, unexpired QA token): the IP check and Cloudflare's always-pass TEST site key for the widget.
      ...(qaAllowed(request) ? { qa: { preview: !cfg.enabled, ipHash8: hashIp(request.ip || "").slice(0, 8) }, turnstileSiteKey: TURNSTILE_TEST_SITE_KEY } : {}),
      plan: "guest",
      daily: { limit: usage.limit, used: usage.used, remaining: usage.remaining, resetInSec: usage.resetInSec },
      features: { editText: { proOnly: settings.features.editTextProOnly, allowed: !settings.features.editTextProOnly } },
      tools: Object.fromEntries(
        PDF_TOOL_DEFS.map((t) => {
          const st = settings.tools[t.id];
          return [
            t.id,
            {
              live: t.live,
              enabled: st.enabled,
              multi: t.multi,
              maxMb: Math.min(cfg.maxMb, st.free.maxMb),
              maxFiles: t.multi ? Math.min(cfg.maxFilesMulti, st.free.maxFiles) : 1,
              perHour: 0,
              usedThisHour: 0,
              kind: t.kind,
              pro: { maxMb: st.pro.maxMb, maxFiles: st.pro.maxFiles, perHour: st.pro.perHour },
            },
          ];
        })
      ),
    };
  });

  /**
   * Starts one guest task: tool on and live, size and file count within the guest caps, bot check (Turnstile), then the
   * daily quota is reserved atomically. Server tools get a single-use upload grant for POST /pdf-tools/run/:tool.
   */
  app.post("/pdf-tools/guest/start", async (request, reply) => {
    const cfg = guestCfg();
    if (!guestEnabledFor(request)) return reply.code(403).send({ error: "PDF tools without an account are not available right now. Please sign in.", code: "GUEST_DISABLED" });
    const ip = request.ip || "unknown";
    if (hitLimit(`pdfg:start:${ip}`, cfg.startsPerHourIp, HOUR)) return reply.code(429).header("Retry-After", "300").send({ error: "Too many requests. Please try again in a few minutes.", code: "RATE_LIMITED" });
    const parsed = startSchema.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ error: "Invalid PDF task", code: "BAD_REQUEST" });
    const { tool, files, feature, turnstileToken } = parsed.data;

    const def = PDF_TOOL_DEFS.find((t) => t.id === tool);
    if (!def) return reply.code(404).send({ error: "Unknown PDF tool.", code: "PDF_TOOL_UNKNOWN" });
    const settings = await getPdfToolSettings();
    const st = settings.tools[tool];
    if (!def.live || !st?.enabled) return reply.code(403).send({ error: `${def.title} is not available right now.`, code: "PDF_TOOL_UNAVAILABLE" });

    const blocked = (reason: "files" | "file_size" | "pro_feature", message: string, limit?: number) =>
      reply.code(403).send({ error: message, code: "PDF_LIMIT", reason, limit, plan: "guest", upgrade: false, signup: true });
    if (feature === "edit-text" && tool === "pdf-editor" && settings.features.editTextProOnly) {
      return blocked("pro_feature", "Edit Text (changing the existing text of a PDF) needs a CVotter plan.");
    }
    const maxFiles = def.multi ? Math.min(cfg.maxFilesMulti, st.free.maxFiles) : 1;
    if (files.length > maxFiles) return blocked("files", `Without an account you can use up to ${maxFiles} file${maxFiles === 1 ? "" : "s"} per task here. A free account allows more.`, maxFiles);
    const maxMb = Math.min(cfg.maxMb, st.free.maxMb);
    if (files.some((f) => f.size > maxMb * MB)) return blocked("file_size", `Without an account, files can be up to ${maxMb} MB. A free account allows bigger files.`, maxMb);

    // Bot check before a slot is spent. A failed check never counts against the visitor's quota.
    const ts = await verifyTurnstile(turnstileToken, request.ip, fetch, { qa: qaAllowed(request) });
    if (!ts.ok) {
      if (ts.reason === "unavailable") return reply.code(503).header("Retry-After", "30").send({ error: "The security check is unavailable. Please try again in a moment.", code: "TURNSTILE_UNAVAILABLE" });
      return reply.code(403).send({ error: "We could not confirm you are human. Reload the page and try again.", code: "TURNSTILE_FAILED" });
    }

    const guest = guestFrom(request, reply);
    const bytes = Math.min(2_000_000_000, files.reduce((a, f) => a + f.size, 0));
    const r = await reserveGuestTask(guest, tool, { files: files.length, bytes });
    if (!r.ok) {
      if (r.usage.resetInSec) reply.header("Retry-After", String(r.usage.resetInSec));
      return reply.code(429).send({
        error: `You've used your ${r.usage.limit} free tasks for today. Create a free account to keep going.`,
        code: "PDF_LIMIT",
        reason: "daily",
        limit: r.usage.limit,
        plan: "guest",
        upgrade: false,
        signup: true,
        retryAfter: r.usage.resetInSec || undefined,
      });
    }
    return {
      ok: true,
      taskId: r.eventId,
      // Only server tools need it (the upload spends it); sent for all tools so the client has one code path.
      grant: def.kind === "server" ? signGrant({ eventId: r.eventId, tool, deviceHash: guest.deviceHash }) : undefined,
      daily: { limit: r.usage.limit, used: r.usage.used, remaining: r.usage.remaining, resetInSec: r.usage.resetInSec },
    };
  });

  /** A browser task that failed: give the slot back (own device only, within 10 minutes, a few per day). */
  app.post<{ Params: { id: string } }>("/pdf-tools/guest/usage/:id/failed", async (request, reply) => {
    if (!guestEnabledFor(request)) return reply.code(403).send({ error: "Not available.", code: "GUEST_DISABLED" });
    const guest = guestFrom(request, reply);
    if (hitLimit(`pdfg:refund:${guest.deviceHash}`, 5, 24 * HOUR)) return reply.code(429).send({ error: "Too many failed tasks today; this one still counts.", code: "PDF_TASK_REFUND_LIMIT" });
    const id = String(request.params.id || "").slice(0, 64);
    const ev = await prisma.pdfGuestEvent.findFirst({ where: { id, deviceHash: guest.deviceHash, consumedAt: null }, select: { id: true, createdAt: true } });
    if (!ev || Date.now() - ev.createdAt.getTime() > 10 * 60_000) return reply.code(404).send({ error: "Task not found.", code: "PDF_TASK_UNKNOWN" });
    await releaseGuestTask(ev.id, guest.deviceHash);
    return { ok: true };
  });
}
