/**
 * Slim backend (Phase 2): the office runner. POST /v1/convert with the raw file
 * (application/octet-stream) and x-file-ext: docx|doc|odt|rtf|txt|xlsx|xls|ods|csv; answers the PDF.
 * One conversion at a time (OFFICE_CONCURRENCY), short queue, shared-secret header.
 * API contract: docs/slim-backend-api.md.
 */
import { createReadStream } from "node:fs";
import os from "node:os";
import path from "node:path";
import Fastify, { type FastifyInstance } from "fastify";
import { BusyError, envNum, guardV1, jobLane, requireSecret, serviceLogger } from "../common";
import { ConvertError, convertInJob, killOfficeProcesses, newOfficeJob, removeOfficeJob, sweepOfficeJobs, type ConvertConfig } from "./convert";

export type OfficeConfig = ConvertConfig & {
  secret: string;
  maxInputBytes: number;
  concurrency: number;
  maxQueue: number;
  maxWaitMs: number;
  sweepAgeMs: number;
  logLevel: string;
};

export function officeConfigFromEnv(): OfficeConfig {
  return {
    secret: requireSecret("OFFICE_SECRET", process.env.OFFICE_SECRET),
    soffice: process.env.OFFICE_SOFFICE_BIN || "/usr/bin/soffice",
    workDir: path.resolve(process.env.OFFICE_WORK_DIR || path.join(os.tmpdir(), "rb-office")),
    timeoutMs: envNum("OFFICE_TIMEOUT_MS", 120_000),
    maxInputBytes: envNum("OFFICE_MAX_INPUT_MB", 100) * 1024 * 1024,
    maxOutputBytes: envNum("OFFICE_MAX_OUTPUT_MB", 200) * 1024 * 1024,
    prlimit: process.env.OFFICE_PRLIMIT_BIN ?? "/usr/bin/prlimit",
    cpuSeconds: envNum("OFFICE_CPU_SECONDS", 150),
    concurrency: envNum("OFFICE_CONCURRENCY", 1),
    maxQueue: envNum("OFFICE_MAX_QUEUE", 4),
    maxWaitMs: envNum("OFFICE_MAX_WAIT_MS", 25_000),
    sweepAgeMs: envNum("OFFICE_SWEEP_AGE_MS", 10 * 60_000),
    logLevel: process.env.LOG_LEVEL || "info",
  };
}

export async function buildOfficeApp(cfg: OfficeConfig): Promise<{ app: FastifyInstance; close: () => Promise<void>; force: () => void }> {
  const app = Fastify({ logger: serviceLogger(cfg.logLevel), bodyLimit: cfg.maxInputBytes });
  const lane = jobLane(cfg.concurrency, cfg.maxQueue, cfg.maxWaitMs);
  app.addContentTypeParser("application/octet-stream", { parseAs: "buffer" }, (_req, body, done) => done(null, body));
  guardV1(app, cfg.secret);

  await sweepOfficeJobs(cfg.workDir, cfg.sweepAgeMs);
  const sweeper = setInterval(() => void sweepOfficeJobs(cfg.workDir, cfg.sweepAgeMs), 5 * 60_000);
  sweeper.unref();

  app.get("/healthz", async () => ({ ok: true, active: lane.active, waiting: lane.waiting }));

  app.post("/v1/convert", async (request, reply) => {
    const ext = String(request.headers["x-file-ext"] || "").toLowerCase();
    const body = request.body;
    if (!Buffer.isBuffer(body)) return reply.code(415).send({ code: "UNSUPPORTED_FORMAT", message: "Send the file as application/octet-stream." });
    let dir = "";
    try {
      const result = await lane.run(async () => {
        dir = await newOfficeJob(cfg.workDir);
        return convertInJob(cfg, dir, body, ext);
      });
      const jobDir = dir;
      const stream = createReadStream(result.file);
      // The folder goes as soon as the answer is done (or the client hung up).
      reply.raw.once("close", () => void removeOfficeJob(cfg.workDir, jobDir));
      return reply.header("content-type", "application/pdf").header("content-length", String(result.size)).header("cache-control", "no-store").send(stream);
    } catch (err) {
      if (dir) await removeOfficeJob(cfg.workDir, dir);
      if (err instanceof ConvertError) {
        request.log.info({ code: err.code, ext }, "office convert rejected");
        return reply.code(err.status).send({ code: err.code, message: err.message });
      }
      if (err instanceof BusyError) return reply.code(503).send({ code: "PDF_BUSY", message: "The converter is busy right now. Please try again in a minute." });
      request.log.error({ err: err instanceof Error ? err.message.slice(0, 300) : String(err) }, "office convert failed");
      return reply.code(500).send({ code: "CONVERT_FAILED", message: "This file could not be converted." });
    }
  });

  app.setErrorHandler((err, _request, reply) => {
    const status = (err as { statusCode?: number }).statusCode;
    if (status === 413) return reply.code(413).send({ code: "TOO_LARGE", message: "The file is too large." });
    if (status === 415) return reply.code(415).send({ code: "UNSUPPORTED_FORMAT", message: "Send the file as application/octet-stream." });
    return reply.code(status && status >= 400 && status < 500 ? status : 500).send({ code: "BAD_REQUEST", message: "Bad request." });
  });

  async function close() {
    clearInterval(sweeper);
    await app.close();
  }
  /** After the drain timeout: drop open connections and kill running conversions. */
  function force() {
    app.server.closeAllConnections();
    killOfficeProcesses();
  }
  return { app, close, force };
}
