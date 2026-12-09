/**
 * Guest (signed-out) PDF tools.
 *
 * - Off by default: PDF_GUEST_ENABLED must be 1/true AND TURNSTILE_SECRET_KEY must be set (fail closed).
 * - A guest is a signed device cookie (rb_gd = <random id>.<HMAC>) plus the client IP. Both are only stored as
 *   HMAC hashes. The daily quota is a rolling 24 h count of PdfGuestEvent rows per device AND per IP.
 * - A task is started with POST /pdf-tools/guest/start (Cloudflare Turnstile verified server-side). Server tools get a
 *   single-use, short-lived, device-bound upload grant (HMAC token); the upload route spends it.
 * - Browser tools never upload a file; the start call is the (advisory) count. Server tools (qpdf / LibreOffice) are the
 *   only guest paths that cost CPU, so those are also limited by size, a concurrency cap and a no-refund-on-bad-input rule.
 * - No new npm dependency: cookie parsing and signing use node:crypto only.
 */
import { createHmac, randomBytes, timingSafeEqual } from "node:crypto";
import type { FastifyReply, FastifyRequest } from "fastify";
import { env } from "../config/env";
import { prisma } from "../prisma";

const num = (v: string | undefined, d: number, min = 0, max = Number.MAX_SAFE_INTEGER) => {
  const n = Number(v);
  return Number.isFinite(n) && n >= min && n <= max ? Math.floor(n) : d;
};
const on = (v: string | undefined) => ["1", "true", "yes", "on"].includes((v ?? "").toLowerCase());

/** Read at call time so tests and a restart with new env both work. */
export function guestCfg() {
  const e = process.env;
  return {
    /** Kill switch. Also needs a Turnstile secret (guest tasks are never open without bot protection). */
    enabled: on(e.PDF_GUEST_ENABLED) && Boolean((e.TURNSTILE_SECRET_KEY ?? "").trim()),
    turnstileSecret: (e.TURNSTILE_SECRET_KEY ?? "").trim(),
    /** Tasks per rolling 24 h per device cookie. */
    dailyDevice: num(e.PDF_GUEST_DAILY_DEVICE, 3, 1, 100),
    /** Tasks per rolling 24 h per IP. Higher than the device cap on purpose: mobile carriers in Pakistan put many people behind one IP (CGNAT). */
    dailyIp: num(e.PDF_GUEST_DAILY_IP, 9, 1, 500),
    maxMb: num(e.PDF_GUEST_MAX_MB, 10, 1, 100),
    /** Files per task in multi-file tools (Merge, JPG to PDF, Scan, Compare ...). */
    maxFilesMulti: num(e.PDF_GUEST_MAX_FILES, 5, 1, 20),
    /** Server-tool jobs a guest may run at the same time on this box (signed-in users keep the rest of the lanes). */
    maxServerJobs: num(e.PDF_GUEST_MAX_SERVER_JOBS, 2, 1, 10),
    /** /guest/start calls per IP per hour (before the daily quota; covers retries and Turnstile failures). */
    startsPerHourIp: num(e.PDF_GUEST_STARTS_PER_HOUR_IP, 60, 5, 5000),
    grantTtlSec: num(e.PDF_GUEST_GRANT_TTL_SEC, 600, 60, 3600),
    turnstileHostnames: (e.TURNSTILE_ALLOWED_HOSTNAMES || "cvotter.com,www.cvotter.com")
      .split(",")
      .map((h) => h.trim().toLowerCase())
      .filter(Boolean),
    turnstileAction: "pdf-guest",
  };
}

/** Free account: tasks per rolling 24 h across all PDF tools (0 = no daily cap). */
export const freeDailyTasks = () => num(process.env.PDF_FREE_DAILY_TASKS, 20, 0, 100000);

// ------------------------------------------------------------------ hashing / device cookie

const key = (label: string) => createHmac("sha256", env.jwtSecret).update(`cvotter/pdf-guest/v1/${label}`).digest();
const hmac = (label: string, value: string) => createHmac("sha256", key(label)).update(value).digest("base64url");
/** Stable pseudonym for the counters (never the raw value). */
export const hashIp = (ip: string) => hmac("ip", ip || "unknown").slice(0, 32);
export const hashDevice = (id: string) => hmac("device", id).slice(0, 32);

export const DEVICE_COOKIE = "rb_gd";
const COOKIE_MAX_AGE = 365 * 24 * 3600;

function safeEq(a: string, b: string) {
  const x = Buffer.from(a);
  const y = Buffer.from(b);
  return x.length === y.length && timingSafeEqual(x, y);
}

export function signDeviceId(id: string) {
  return `${id}.${hmac("cookie", id)}`;
}

/** The device id when the cookie is present AND its signature is valid, else null. */
export function readDeviceCookie(header: string | undefined): string | null {
  if (!header) return null;
  for (const part of header.split(";")) {
    const i = part.indexOf("=");
    if (i < 0 || part.slice(0, i).trim() !== DEVICE_COOKIE) continue;
    const raw = part.slice(i + 1).trim();
    const dot = raw.lastIndexOf(".");
    if (dot < 8 || dot > 64) return null;
    const id = raw.slice(0, dot);
    return /^[A-Za-z0-9_-]{8,64}$/.test(id) && safeEq(raw.slice(dot + 1), hmac("cookie", id)) ? id : null;
  }
  return null;
}

// ------------------------------------------------------------------ QA preview (flag still off for everyone else)

const QA_COOKIE = "rb_gqa";
/**
 * QA token: PDF_GUEST_QA_TOKEN (>= 16 chars) valid until PDF_GUEST_QA_TOKEN_EXPIRES (ISO date or epoch ms). Fails closed:
 * no expiry, a bad date or a past date = no QA access. Rotate by writing a new token + expiry to .env and restarting.
 */
export const QA_MAX_TTL_MS = 7 * 24 * 3_600_000;
export function qaExpiresAt(now = Date.now()): number {
  const raw = (process.env.PDF_GUEST_QA_TOKEN_EXPIRES ?? "").trim();
  if (!raw) return 0;
  const t = /^\d{10,}$/.test(raw) ? Number(raw) : Date.parse(raw);
  if (!Number.isFinite(t) || t <= now) return 0;
  return Math.min(t, now + QA_MAX_TTL_MS);
}
const qaToken = () => {
  const t = (process.env.PDF_GUEST_QA_TOKEN ?? "").trim();
  return t.length >= 16 && qaExpiresAt() > 0 ? t : "";
};

/**
 * Cloudflare's documented always-pass Turnstile TEST keys. Used ONLY for a request that carries a valid, unexpired QA
 * token (header or QA cookie), so the automated QA browser can pass the widget. Everyone else gets the real keys.
 */
export const TURNSTILE_TEST_SITE_KEY = "1x00000000000000000000AA";
export const TURNSTILE_TEST_SECRET = "1x0000000000000000000000000000000AA";
/** Cookie value that proves "this browser opened the QA link": HMAC of the token, so changing/removing the token revokes it. */
const qaCookieValue = () => (qaToken().length >= 16 ? hmac("qa", `${qaToken()}|${process.env.PDF_GUEST_QA_TOKEN_EXPIRES ?? ""}`) : "");

function cookieValue(header: string | undefined, name: string): string {
  for (const part of (header ?? "").split(";")) {
    const i = part.indexOf("=");
    if (i > 0 && part.slice(0, i).trim() === name) return part.slice(i + 1).trim();
  }
  return "";
}

/** True for a request that carries the QA header (X-Pdf-Guest-Qa) or the QA cookie. Always false without PDF_GUEST_QA_TOKEN. */
export function qaAllowed(request: FastifyRequest): boolean {
  const t = qaToken();
  if (t.length < 16) return false;
  const h = request.headers["x-pdf-guest-qa"];
  if (typeof h === "string" && h.length <= 200 && safeEq(h, t)) return true;
  const c = cookieValue(request.headers.cookie, QA_COOKIE);
  const want = qaCookieValue();
  return Boolean(c && want && c.length <= 200 && safeEq(c, want));
}
export function qaTokenMatches(candidate: unknown): boolean {
  const t = qaToken();
  return t.length >= 16 && typeof candidate === "string" && candidate.length <= 200 && safeEq(candidate, t);
}
export function qaSetCookie(reply: FastifyReply) {
  const secure = env.isProd || /^https:/i.test(env.appUrl || "");
  const maxAge = Math.max(0, Math.min(43200, Math.floor((qaExpiresAt() - Date.now()) / 1000)));
  reply.header("Set-Cookie", `${QA_COOKIE}=${qaCookieValue()}; Path=${env.apiPublicPath}; Max-Age=${maxAge}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`);
}

/**
 * Guest mode for THIS request: on for everybody when PDF_GUEST_ENABLED=1, otherwise only for QA (header or cookie) while a
 * Turnstile secret exists. Without the secret it is always off (fail closed).
 */
export function guestEnabledFor(request: FastifyRequest): boolean {
  const c = guestCfg();
  if (!c.turnstileSecret) return false;
  return c.enabled || qaAllowed(request);
}

export type Guest = { deviceId: string; deviceHash: string; ipHash: string; ip: string };

/** Resolves the guest and sets the signed cookie when it is missing or forged (HttpOnly, Secure in production, Lax). */
export function guestFrom(request: FastifyRequest, reply: FastifyReply): Guest {
  let deviceId = readDeviceCookie(request.headers.cookie);
  if (!deviceId) {
    deviceId = randomBytes(18).toString("base64url");
    const secure = env.isProd || /^https:/i.test(env.appUrl || "");
    reply.header(
      "Set-Cookie",
      `${DEVICE_COOKIE}=${signDeviceId(deviceId)}; Path=${env.apiPublicPath}/pdf-tools; Max-Age=${COOKIE_MAX_AGE}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`
    );
  }
  const ip = request.ip || "";
  return { deviceId, deviceHash: hashDevice(deviceId), ipHash: hashIp(ip), ip };
}

// ------------------------------------------------------------------ upload grant (server tools)

export type GrantPayload = { e: string; t: string; d: string; x: number };

export function signGrant(p: { eventId: string; tool: string; deviceHash: string }, now = Date.now()): string {
  const body: GrantPayload = { e: p.eventId, t: p.tool, d: p.deviceHash, x: Math.floor(now / 1000) + guestCfg().grantTtlSec };
  const b = Buffer.from(JSON.stringify(body)).toString("base64url");
  return `${b}.${hmac("grant", b)}`;
}

export function verifyGrant(token: string | undefined, now = Date.now()): GrantPayload | null {
  if (!token || token.length > 400) return null;
  const dot = token.lastIndexOf(".");
  if (dot < 1) return null;
  const b = token.slice(0, dot);
  if (!safeEq(token.slice(dot + 1), hmac("grant", b))) return null;
  try {
    const p = JSON.parse(Buffer.from(b, "base64url").toString("utf8")) as GrantPayload;
    if (typeof p.e !== "string" || typeof p.t !== "string" || typeof p.d !== "string" || typeof p.x !== "number") return null;
    return p.x * 1000 >= now ? p : null;
  } catch {
    return null;
  }
}

// ------------------------------------------------------------------ Turnstile

export type TurnstileResult = { ok: true } | { ok: false; reason: "missing" | "invalid" | "unavailable" };

/** Server-side Siteverify. Fails closed: a network error or a non-200 answer is "unavailable", never a pass. */
export async function verifyTurnstile(token: unknown, ip: string, fetchImpl: typeof fetch = fetch, opts: { qa?: boolean } = {}): Promise<TurnstileResult> {
  const cfg = guestCfg();
  if (typeof token !== "string" || token.length < 10 || token.length > 2048) return { ok: false, reason: "missing" };
  // The test secret only for a caller that proved a valid QA token (checked by the route with qaAllowed()).
  const qa = opts.qa === true;
  try {
    const body = new URLSearchParams({ secret: qa ? TURNSTILE_TEST_SECRET : cfg.turnstileSecret, response: token });
    if (ip) body.set("remoteip", ip);
    const res = await fetchImpl("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      body,
      signal: AbortSignal.timeout(6000),
    });
    if (!res.ok) return { ok: false, reason: "unavailable" };
    const j = (await res.json()) as { success?: boolean; hostname?: string; action?: string };
    if (!j.success) return { ok: false, reason: "invalid" };
    // Test-key answers carry a placeholder hostname/action; the QA token already proved who this is.
    if (qa) return { ok: true };
    // The token must have been issued for our site and for this widget action (a token from another site is rejected).
    if (j.hostname && cfg.turnstileHostnames.length && !cfg.turnstileHostnames.includes(String(j.hostname).toLowerCase())) return { ok: false, reason: "invalid" };
    if (j.action && j.action !== cfg.turnstileAction) return { ok: false, reason: "invalid" };
    return { ok: true };
  } catch {
    return { ok: false, reason: "unavailable" };
  }
}

// ------------------------------------------------------------------ quota

const DAY_MS = 24 * 3_600_000;

export type GuestUsage = {
  device: number;
  ip: number;
  limit: number;
  used: number;
  remaining: number;
  /** Seconds until the oldest counted task leaves the 24 h window (0 when none). */
  resetInSec: number;
};

/** The binding count is whichever of device / IP is closer to its own cap. */
export async function guestUsage(g: Pick<Guest, "deviceHash" | "ipHash">): Promise<GuestUsage> {
  const cfg = guestCfg();
  const since = new Date(Date.now() - DAY_MS);
  const [dev, ip, oldest] = await Promise.all([
    prisma.pdfGuestEvent.count({ where: { deviceHash: g.deviceHash, createdAt: { gte: since } } }),
    prisma.pdfGuestEvent.count({ where: { ipHash: g.ipHash, createdAt: { gte: since } } }),
    prisma.pdfGuestEvent.findFirst({ where: { deviceHash: g.deviceHash, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
  ]);
  return summarize(dev, ip, cfg, oldest?.createdAt);
}

export function summarize(dev: number, ip: number, cfg = guestCfg(), oldest?: Date): GuestUsage {
  const remDev = Math.max(0, cfg.dailyDevice - dev);
  const remIp = Math.max(0, cfg.dailyIp - ip);
  const remaining = Math.min(remDev, remIp);
  return {
    device: dev,
    ip,
    limit: cfg.dailyDevice,
    used: Math.min(cfg.dailyDevice, cfg.dailyDevice - remaining),
    remaining,
    resetInSec: oldest ? Math.max(1, Math.ceil((oldest.getTime() + DAY_MS - Date.now()) / 1000)) : 0,
  };
}

/**
 * Count + check + record in one transaction. Postgres advisory locks (device first, then IP, always in that order, so two
 * requests cannot deadlock) make parallel requests unable to all see "2 of 3 used".
 */
export async function reserveGuestTask(g: Guest, tool: string, data: { files: number; bytes: number }) {
  const cfg = guestCfg();
  return prisma.$transaction(async (tx) => {
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pdfg:d:" + g.deviceHash}))`;
    await tx.$executeRaw`SELECT pg_advisory_xact_lock(hashtext(${"pdfg:i:" + g.ipHash}))`;
    const since = new Date(Date.now() - DAY_MS);
    const [dev, ip, oldest] = await Promise.all([
      tx.pdfGuestEvent.count({ where: { deviceHash: g.deviceHash, createdAt: { gte: since } } }),
      tx.pdfGuestEvent.count({ where: { ipHash: g.ipHash, createdAt: { gte: since } } }),
      tx.pdfGuestEvent.findFirst({ where: { deviceHash: g.deviceHash, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } }),
    ]);
    if (dev >= cfg.dailyDevice || ip >= cfg.dailyIp) {
      return { ok: false as const, usage: summarize(dev, ip, cfg, oldest?.createdAt), by: dev >= cfg.dailyDevice ? ("device" as const) : ("ip" as const) };
    }
    const ev = await tx.pdfGuestEvent.create({
      data: { deviceHash: g.deviceHash, ipHash: g.ipHash, tool: tool.slice(0, 40), files: data.files, bytes: data.bytes },
      select: { id: true },
    });
    return { ok: true as const, eventId: ev.id, usage: summarize(dev + 1, ip + 1, cfg, oldest?.createdAt) };
  });
}

/** Gives a slot back (the task failed through our fault). Only the owning device may do it. */
export async function releaseGuestTask(eventId: string, deviceHash: string) {
  await prisma.pdfGuestEvent.deleteMany({ where: { id: eventId, deviceHash } }).catch(() => undefined);
}

/** Single use: true only for the first caller. */
/** Server tools: store the real (streamed) size of the guest upload, not the size the browser claimed at /guest/start. */
export async function recordGuestBytes(eventId: string, deviceHash: string, bytes: number) {
  await prisma.pdfGuestEvent.updateMany({ where: { id: eventId, deviceHash }, data: { bytes: Math.min(2_000_000_000, Math.max(0, Math.floor(bytes))) } }).catch(() => undefined);
}

export async function spendGrant(eventId: string, deviceHash: string, tool: string): Promise<boolean> {
  const r = await prisma.pdfGuestEvent.updateMany({ where: { id: eventId, deviceHash, tool, consumedAt: null }, data: { consumedAt: new Date() } });
  return r.count === 1;
}

/** Rows older than 3 days are of no use (the window is 24 h). Called hourly. */
export async function purgeGuestEvents() {
  const r = await prisma.pdfGuestEvent.deleteMany({ where: { createdAt: { lt: new Date(Date.now() - 3 * DAY_MS) } } });
  return r.count;
}

// ------------------------------------------------------------------ server-job concurrency cap

let activeServerJobs = 0;
/** Returns a release function, or null when guests already hold their share of the converter. */
export function takeGuestServerSlot(): (() => void) | null {
  if (activeServerJobs >= guestCfg().maxServerJobs) return null;
  activeServerJobs++;
  let done = false;
  return () => {
    if (!done) {
      done = true;
      activeServerJobs--;
    }
  };
}
