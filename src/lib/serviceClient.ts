/**
 * Slim backend (Phase 2): tiny HTTP client for the internal services (renderer, office runner).
 * POST only, shared-secret header, hard timeout, no redirects, response size cap.
 * Errors come back as ServiceError with the service's own code (see docs/slim-backend-api.md).
 */
import { createWriteStream } from "node:fs";
import fs from "node:fs/promises";

/** Header that carries the shared secret on every call to an internal service. */
export const SERVICE_SECRET_HEADER = "x-service-secret";
/** Secrets shorter than this are refused on both sides. */
export const SERVICE_SECRET_MIN = 32;

export class ServiceError extends Error {
  constructor(
    public readonly status: number,
    public readonly code: string,
    message: string,
    public readonly pageLog?: string[]
  ) {
    super(message);
    this.name = "ServiceError";
  }
}

export type RemoteService = { url: string; secret: string; timeoutMs: number };

function readService(urlVar: string, secretVar: string, timeoutVar: string, defaultTimeoutMs: number): RemoteService | null {
  const url = (process.env[urlVar] || "").trim().replace(/\/+$/, "");
  if (!url) return null;
  return { url, secret: process.env[secretVar] || "", timeoutMs: Number(process.env[timeoutVar]) || defaultTimeoutMs };
}

/** RENDERER_URL set = PDFs are drawn by the renderer service. Unset = local Chrome (today). */
export function rendererService(): RemoteService | null {
  return readService("RENDERER_URL", "RENDERER_SECRET", "RENDERER_TIMEOUT_MS", 110_000);
}

/** OFFICE_URL set = Word/Excel to PDF runs in the office runner. Unset = local soffice (today). */
export function officeService(): RemoteService | null {
  return readService("OFFICE_URL", "OFFICE_SECRET", "OFFICE_CLIENT_TIMEOUT_MS", 150_000);
}

/** Fails closed: a configured URL with a missing/short secret or a non-http URL never falls back to local. */
function checkService(s: RemoteService) {
  let ok = false;
  try {
    const u = new URL(s.url);
    ok = (u.protocol === "http:" || u.protocol === "https:") && !u.username && !u.password;
  } catch {
    ok = false;
  }
  if (!ok) throw new ServiceError(503, "SERVICE_MISCONFIGURED", "The service URL is not valid.");
  if (s.secret.length < SERVICE_SECRET_MIN) throw new ServiceError(503, "SERVICE_MISCONFIGURED", "The service secret is missing or too short.");
}

export type ServiceCall = {
  service: RemoteService;
  /** Path on the service, e.g. "/v1/render/resume". */
  path: string;
  body: string | Buffer | Uint8Array;
  contentType: string;
  maxBytes: number;
  headers?: Record<string, string>;
};

async function send(call: ServiceCall, signal: AbortSignal): Promise<Response> {
  checkService(call.service);
  try {
    return await fetch(call.service.url + call.path, {
      method: "POST",
      headers: { ...call.headers, "content-type": call.contentType, [SERVICE_SECRET_HEADER]: call.service.secret },
      // Buffer / Uint8Array / string are all valid fetch bodies at runtime (Node 22).
      body: call.body as unknown as RequestInit["body"],
      redirect: "error",
      signal,
    });
  } catch (err) {
    throw transportError(err);
  }
}

function transportError(err: unknown): ServiceError {
  if (err instanceof ServiceError) return err;
  const name = (err as { name?: string })?.name;
  if (name === "TimeoutError" || name === "AbortError") return new ServiceError(504, "SERVICE_TIMEOUT", "The service did not answer in time.");
  return new ServiceError(503, "SERVICE_UNAVAILABLE", "The service is not reachable.");
}

async function* chunks(res: Response, maxBytes: number): AsyncGenerator<Uint8Array> {
  if (!res.body) return;
  const reader = res.body.getReader();
  let total = 0;
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      total += value.byteLength;
      if (total > maxBytes) throw new ServiceError(502, "RESPONSE_TOO_LARGE", "The service answer is too large.");
      yield value;
    }
  } finally {
    reader.cancel().catch(() => undefined);
  }
}

async function readAll(res: Response, maxBytes: number): Promise<Buffer> {
  const parts: Uint8Array[] = [];
  for await (const c of chunks(res, maxBytes)) parts.push(c);
  return Buffer.concat(parts);
}

async function errorOf(res: Response): Promise<ServiceError> {
  let j: { code?: unknown; message?: unknown; pageLog?: unknown } = {};
  try {
    j = JSON.parse((await readAll(res, 256 * 1024)).toString("utf8"));
  } catch {
    j = {};
  }
  const pageLog = Array.isArray(j.pageLog) ? j.pageLog.filter((s): s is string => typeof s === "string").slice(0, 50) : undefined;
  return new ServiceError(
    res.status,
    typeof j.code === "string" ? j.code.slice(0, 64) : "SERVICE_ERROR",
    typeof j.message === "string" ? j.message.slice(0, 500) : "The service answered HTTP " + res.status + ".",
    pageLog
  );
}

/** POST and return the whole answer (2xx only; anything else throws ServiceError). */
export async function callService(call: ServiceCall): Promise<Buffer> {
  const signal = AbortSignal.timeout(call.service.timeoutMs);
  const res = await send(call, signal);
  try {
    if (!res.ok) throw await errorOf(res);
    return await readAll(res, call.maxBytes);
  } catch (err) {
    throw transportError(err);
  }
}

/** POST and stream a 2xx answer into a new file (0600). The file is removed when anything fails. */
export async function callServiceToFile(call: ServiceCall, file: string): Promise<number> {
  const signal = AbortSignal.timeout(call.service.timeoutMs);
  const res = await send(call, signal);
  if (!res.ok) {
    try {
      throw await errorOf(res);
    } catch (err) {
      throw transportError(err);
    }
  }
  const out = createWriteStream(file, { flags: "wx", mode: 0o600 });
  let total = 0;
  try {
    for await (const c of chunks(res, call.maxBytes)) {
      total += c.byteLength;
      if (!out.write(c)) await new Promise<void>((r) => out.once("drain", () => r()));
    }
    await new Promise<void>((resolve, reject) => out.end((err?: Error | null) => (err ? reject(err) : resolve())));
    return total;
  } catch (err) {
    out.destroy();
    await fs.rm(file, { force: true });
    throw transportError(err);
  }
}
