/** Shared bits of the internal services (renderer, office runner). No app config, no database. */
import { createHash, timingSafeEqual } from "node:crypto";
import type { FastifyInstance } from "fastify";
import { SERVICE_SECRET_HEADER, SERVICE_SECRET_MIN } from "../lib/serviceClient";

export { SERVICE_SECRET_HEADER, SERVICE_SECRET_MIN };

/** Constant-time compare (hashing first hides the length too). */
export function secretOk(given: unknown, expected: string): boolean {
  if (typeof given !== "string" || !given || expected.length < SERVICE_SECRET_MIN) return false;
  const a = createHash("sha256").update(given).digest();
  const b = createHash("sha256").update(expected).digest();
  return timingSafeEqual(a, b);
}

/** Startup check: a service never runs without a strong secret. */
export function requireSecret(name: string, value: string | undefined): string {
  if (!value || value.length < SERVICE_SECRET_MIN) throw new Error(name + " must be set (at least " + SERVICE_SECRET_MIN + " characters).");
  return value;
}

export function envNum(name: string, fallback: number): number {
  const n = Number(process.env[name]);
  return Number.isFinite(n) && n > 0 ? n : fallback;
}

/** Every /v1 route needs the shared secret; /healthz does not (it shows nothing private). */
export function guardV1(app: FastifyInstance, secret: string) {
  app.addHook("onRequest", async (request, reply) => {
    if (!request.url.startsWith("/v1/")) return;
    if (!secretOk(request.headers[SERVICE_SECRET_HEADER], secret)) {
      return reply.code(401).send({ code: "UNAUTHORIZED", message: "Missing or wrong service secret." });
    }
  });
}

export class BusyError extends Error {
  constructor() {
    super("busy");
    this.name = "BusyError";
  }
}

/** FIFO semaphore: at most "concurrency" jobs run, at most "maxQueue" wait, each waits at most maxWaitMs. */
export function jobLane(concurrency: number, maxQueue: number, maxWaitMs: number) {
  let active = 0;
  const waiting: Array<() => void> = [];
  return {
    get active() {
      return active;
    },
    get waiting() {
      return waiting.length;
    },
    async run<T>(job: () => Promise<T>): Promise<T> {
      if (active >= concurrency) {
        if (waiting.length >= maxQueue) throw new BusyError();
        let wake!: () => void;
        const turn = new Promise<void>((r) => (wake = r));
        waiting.push(wake);
        let timer: NodeJS.Timeout | undefined;
        const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), maxWaitMs)));
        const first = await Promise.race([turn.then(() => "turn" as const), late]);
        clearTimeout(timer);
        if (first === "late") {
          const i = waiting.indexOf(wake);
          if (i >= 0) waiting.splice(i, 1);
          else waiting.shift()?.(); // woken at the same moment: pass the turn on
          throw new BusyError();
        }
      }
      active++;
      try {
        return await job();
      } finally {
        active--;
        waiting.shift()?.();
      }
    },
  };
}

/** Logger options: never log the secret header. */
export function serviceLogger(level: string) {
  return { level, redact: ["req.headers[\"" + SERVICE_SECRET_HEADER + "\"]", "req.headers.authorization"] };
}
