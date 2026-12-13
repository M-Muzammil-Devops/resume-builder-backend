/**
 * Graceful shutdown shared by the API, the renderer service and the office runner.
 * On SIGTERM / SIGINT: stop accepting, let in-flight work finish for up to SHUTDOWN_TIMEOUT_MS
 * (default 25 s), then close what is left. When the drain takes longer, force() is called
 * (drop connections, kill children) and the process exits 1. A second signal is ignored.
 */
export const DEFAULT_SHUTDOWN_TIMEOUT_MS = 25_000;

export function shutdownTimeoutMs(raw: string | undefined = process.env.SHUTDOWN_TIMEOUT_MS): number {
  const n = Number(raw);
  return Number.isFinite(n) && n >= 0 && raw !== undefined && raw !== "" ? n : DEFAULT_SHUTDOWN_TIMEOUT_MS;
}

type Proc = { once(signal: string, handler: () => void): unknown };

export type ShutdownOptions = {
  name: string;
  /** Stops accepting and waits for in-flight work, then releases resources (browser, Prisma, Redis). */
  close: () => Promise<void>;
  /** Called when the drain exceeds the timeout, before the exit. */
  force?: () => void;
  timeoutMs?: number;
  log?: (message: string, data?: Record<string, unknown>) => void;
  exit?: (code: number) => void;
  proc?: Proc;
  signals?: string[];
};

/** Installs the signal handlers. Returns the trigger (also used by tests): resolves with the exit code. */
export function installShutdown(opts: ShutdownOptions): (signal?: string) => Promise<number> {
  const log = opts.log ?? ((m, d) => console.log(JSON.stringify({ level: "info", msg: m, ...d })));
  const exit = opts.exit ?? ((code: number) => process.exit(code));
  const timeoutMs = opts.timeoutMs ?? shutdownTimeoutMs();
  let running: Promise<number> | null = null;

  const trigger = (signal = "SIGTERM"): Promise<number> => {
    if (running) return running;
    running = (async () => {
      const started = Date.now();
      log(opts.name + ": " + signal + " received, draining (max " + timeoutMs + " ms)");
      let timer: NodeJS.Timeout | undefined;
      const late = new Promise<"late">((r) => (timer = setTimeout(() => r("late"), timeoutMs)));
      let code = 0;
      try {
        const first = await Promise.race([opts.close().then(() => "done" as const), late]);
        if (first === "late") {
          log(opts.name + ": drain timed out, forcing");
          code = 1;
          try {
            opts.force?.();
          } catch {
            /* nothing more to do */
          }
        }
      } catch (err) {
        log(opts.name + ": shutdown failed", { err: String(err).slice(0, 200) });
        code = 1;
      } finally {
        clearTimeout(timer);
      }
      log(opts.name + ": exit " + code, { ms: Date.now() - started });
      exit(code);
      return code;
    })();
    return running;
  };

  const proc = opts.proc ?? process;
  for (const sig of opts.signals ?? ["SIGTERM", "SIGINT"]) proc.once(sig, () => void trigger(sig));
  return trigger;
}
