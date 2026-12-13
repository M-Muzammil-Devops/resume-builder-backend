/**
 * Slim backend (Phase 2): the renderer service. One shared Chrome, at most RENDERER_CONCURRENCY
 * (default 2) jobs at a time, a fresh incognito browser context per job (no cookies, cache or
 * storage shared between users), and the exact same page flow as the API (src/render).
 * API contract: docs/slim-backend-api.md.
 */
import Fastify, { type FastifyInstance } from "fastify";
import type { Browser, BrowserContext } from "puppeteer-core";
import { z } from "zod";
import { PrintRenderError } from "../../lib/exportFormats";
import { killLiveBrowsers, launchBrowser } from "../../render/browser";
import { renderHtmlPdf } from "../../render/htmlPdf";
import { renderResumePdf } from "../../render/resumePdf";
import { BusyError, envNum, guardV1, jobLane, requireSecret, serviceLogger } from "../common";

export type RendererConfig = {
  secret: string;
  concurrency: number;
  maxQueue: number;
  maxWaitMs: number;
  /** Whole job (page open to PDF bytes). The print JWT lives 2 minutes, so keep wait + job below that. */
  jobTimeoutMs: number;
  /** Origins the print view may be loaded from (PRINT_BASE_URL origin of the API). */
  allowedPrintOrigins: string[];
  /** A new Chrome after this many jobs (only when idle), so leaks never pile up. */
  recycleAfter: number;
  /** Largest JSON body (letter HTML). */
  bodyLimitBytes: number;
  logLevel: string;
  launch: () => Promise<Browser>;
};

export function rendererConfigFromEnv(): RendererConfig {
  const origins = (process.env.RENDERER_ALLOWED_PRINT_ORIGINS || "")
    .split(",")
    .map((s) => s.trim())
    .filter(Boolean)
    .map((s) => new URL(s).origin);
  if (!origins.length) throw new Error("RENDERER_ALLOWED_PRINT_ORIGINS must list the print view origin (e.g. http://frontend:3000).");
  return {
    secret: requireSecret("RENDERER_SECRET", process.env.RENDERER_SECRET),
    concurrency: envNum("RENDERER_CONCURRENCY", 2),
    maxQueue: envNum("RENDERER_MAX_QUEUE", 8),
    maxWaitMs: envNum("RENDERER_MAX_WAIT_MS", 30_000),
    jobTimeoutMs: envNum("RENDERER_JOB_TIMEOUT_MS", 80_000),
    allowedPrintOrigins: origins,
    recycleAfter: envNum("RENDERER_RECYCLE_AFTER", 200),
    bodyLimitBytes: envNum("RENDERER_BODY_LIMIT_MB", 2) * 1024 * 1024,
    logLevel: process.env.LOG_LEVEL || "info",
    launch: launchBrowser,
  };
}

const pageSize = z.enum(["A4", "US Letter"]);
const resumeBody = z
  .object({
    printUrl: z.string().min(1).max(2048),
    token: z.string().min(1).max(4096),
    pageSize,
    watermark: z.string().max(200).nullable(),
    marginMm: z.number().min(0).max(50),
    publicOrigin: z.string().max(200),
  })
  .strict();
const htmlBody = z.object({ html: z.string().min(1), pageSize }).strict();

/** The print view must be <allowed origin>/print/<id> and nothing else (no SSRF through the renderer). */
export function printUrlOk(raw: string, allowed: string[]): boolean {
  try {
    const u = new URL(raw);
    return allowed.includes(u.origin) && !u.username && !u.password && !u.search && !u.hash && /^\/print\/[^/]+$/.test(u.pathname);
  } catch {
    return false;
  }
}

function publicOriginOk(raw: string): boolean {
  if (raw === "") return true;
  try {
    const u = new URL(raw);
    return (u.protocol === "https:" || u.protocol === "http:") && u.origin === raw;
  } catch {
    return false;
  }
}

class JobTimeout extends Error {}

export async function buildRendererApp(cfg: RendererConfig): Promise<{ app: FastifyInstance; close: () => Promise<void>; force: () => void }> {
  const app = Fastify({ logger: serviceLogger(cfg.logLevel), bodyLimit: cfg.bodyLimitBytes });
  const lane = jobLane(cfg.concurrency, cfg.maxQueue, cfg.maxWaitMs);
  let browser: Browser | null = null;
  let launching: Promise<Browser> | null = null;
  let jobsOnBrowser = 0;
  let closing = false;

  async function getBrowser(): Promise<Browser> {
    if (browser && browser.connected) return browser;
    if (!launching) {
      launching = cfg
        .launch()
        .then((b) => {
          browser = b;
          jobsOnBrowser = 0;
          b.on("disconnected", () => {
            if (browser === b) browser = null;
          });
          return b;
        })
        .finally(() => {
          launching = null;
        });
    }
    return launching;
  }

  async function recycleIfIdle() {
    if (lane.active > 0 || !browser || jobsOnBrowser < cfg.recycleAfter) return;
    const old = browser;
    browser = null;
    await old.close().catch(() => undefined);
  }

  function runJob<T>(fn: (ctx: BrowserContext) => Promise<T>): Promise<T> {
    return lane
      .run(async () => {
        const b = await getBrowser();
        jobsOnBrowser++;
        const ctx = await b.createBrowserContext();
        let timer: NodeJS.Timeout | undefined;
        try {
          const work = fn(ctx);
          work.catch(() => undefined); // a timed-out job may still reject later
          return await Promise.race([work, new Promise<never>((_, reject) => (timer = setTimeout(() => reject(new JobTimeout()), cfg.jobTimeoutMs)))]);
        } finally {
          clearTimeout(timer);
          await ctx.close().catch(() => undefined);
        }
      })
      .finally(() => void recycleIfIdle());
  }

  function sendError(reply: import("fastify").FastifyReply, err: unknown, log: import("fastify").FastifyBaseLogger) {
    if (err instanceof PrintRenderError) {
      log.warn({ msg: err.message, pageLog: err.pageLog }, "print render failed");
      return reply.code(422).send({ code: "PRINT_RENDER", message: err.message, pageLog: err.pageLog });
    }
    if (err instanceof BusyError) return reply.code(503).send({ code: "RENDERER_BUSY", message: "The renderer is busy. Try again in a minute." });
    if (err instanceof JobTimeout) return reply.code(504).send({ code: "RENDER_TIMEOUT", message: "The render took too long." });
    const message = err instanceof Error ? err.message : String(err);
    log.error({ err: message.slice(0, 500) }, "render failed");
    if (/Could not find Chrome|Failed to launch/i.test(message)) return reply.code(503).send({ code: "RENDERER_UNAVAILABLE", message: "Chrome could not start." });
    return reply.code(500).send({ code: "RENDER_FAILED", message: "The PDF could not be created." });
  }

  guardV1(app, cfg.secret);

  app.get("/healthz", async () => ({ ok: !closing, browser: Boolean(browser && browser.connected), active: lane.active, waiting: lane.waiting }));

  app.post("/v1/render/resume", async (request, reply) => {
    const parsed = resumeBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "BAD_REQUEST", message: "Invalid render job." });
    const job = parsed.data;
    if (!printUrlOk(job.printUrl, cfg.allowedPrintOrigins)) return reply.code(400).send({ code: "BAD_PRINT_URL", message: "printUrl is not an allowed print view." });
    if (!publicOriginOk(job.publicOrigin)) return reply.code(400).send({ code: "BAD_REQUEST", message: "publicOrigin must be an http(s) origin or empty." });
    try {
      const pdf = await runJob((ctx) => renderResumePdf(ctx, job, { info: (o, m) => request.log.info(o as object, m) }));
      return reply.header("content-type", "application/pdf").header("cache-control", "no-store").send(Buffer.from(pdf));
    } catch (err) {
      return sendError(reply, err, request.log);
    }
  });

  app.post("/v1/render/html", async (request, reply) => {
    const parsed = htmlBody.safeParse(request.body);
    if (!parsed.success) return reply.code(400).send({ code: "BAD_REQUEST", message: "Invalid render job." });
    try {
      const pdf = await runJob((ctx) => renderHtmlPdf(ctx, parsed.data.html, parsed.data.pageSize));
      return reply.header("content-type", "application/pdf").header("cache-control", "no-store").send(Buffer.from(pdf));
    } catch (err) {
      return sendError(reply, err, request.log);
    }
  });

  async function close() {
    closing = true;
    await app.close();
    const b = browser || (launching ? await launching.catch(() => null) : null);
    browser = null;
    if (b) await b.close().catch(() => undefined);
  }

  /** After the drain timeout: drop open connections and kill Chrome. */
  function force() {
    app.server.closeAllConnections();
    killLiveBrowsers();
  }

  return { app, close, force };
}
