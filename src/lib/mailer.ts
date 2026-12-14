import { promises as dns } from "node:dns";
import nodemailer from "nodemailer";
import { env } from "../config/env";

export function mailConfigured() {
  return Boolean(env.smtpHost);
}

/** One transport for the process (was rebuilt on every send). Reset when settings change in tests. */
let transportCache: { key: string; t: ReturnType<typeof nodemailer.createTransport> } | null = null;

function transportOf() {
  const key = [env.smtpHost, env.smtpPort, env.smtpUser, env.smtpRequireTls].join("|");
  if (transportCache && transportCache.key === key) return transportCache.t;
  const t = nodemailer.createTransport({
    host: env.smtpHost,
    port: env.smtpPort,
    secure: env.smtpPort === 465,
    requireTLS: env.smtpPort !== 465 && env.smtpRequireTls,
    auth: env.smtpUser ? { user: env.smtpUser, pass: env.smtpPass } : undefined,
    connectionTimeout: 15000,
    greetingTimeout: 15000,
    socketTimeout: 20000,
  });
  transportCache = { key, t };
  return t;
}

/** Bare address out of `"Name" <a@b.c>` or `a@b.c`. */
export function addressOf(from: string): string {
  const m = /<([^>]+)>/.exec(from);
  return (m ? m[1] : from).trim().replace(/^['"]|['"]$/g, "").toLowerCase();
}

export function domainOf(address: string): string {
  const at = address.lastIndexOf("@");
  return at < 0 ? "" : address.slice(at + 1).toLowerCase();
}

const GOOGLE_RELAYS = /(^|\.)(gmail|googlemail|google)\.com$/i;
const GOOGLE_MAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
/** Amazon SES SMTP endpoints (email-smtp.<region>.amazonaws.com). */
export const SES_RELAY = /^email-smtp(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/i;

/**
 * Sender-authentication check. Gmail's relay answers "250 OK" even when the receiving side will
 * later drop or bounce the message, so a green SMTP login is not proof mail arrives.
 * Returns a human-readable problem, or null when the From domain can pass SPF for this relay.
 * `spf` is the From domain's SPF TXT record (null = none / lookup failed).
 */
export function senderAuthIssue(input: { host: string; user: string; from: string; spf: string | null }): string | null {
  const fromAddr = addressOf(input.from);
  const fromDomain = domainOf(fromAddr);
  if (!fromDomain) return "SMTP_FROM has no valid email address";
  // SES: the From domain is a verified SES identity signed with Easy DKIM (aligned), and the default
  // MAIL FROM (amazonses.com) passes SPF on its own, so no SPF include is needed on the From domain.
  if (SES_RELAY.test(input.host)) return null;
  if (!GOOGLE_RELAYS.test(input.host)) return null; // only the Google relay is SPF-checked here
  if (GOOGLE_MAIL_DOMAINS.has(fromDomain)) {
    const userAddr = input.user.toLowerCase();
    return userAddr && userAddr !== fromAddr
      ? "SMTP_FROM is a Gmail address other than SMTP_USER; Gmail rewrites it unless it is a verified alias"
      : null;
  }
  // Custom domain sent through Google: its SPF must authorise Google, or Gmail drops the mail.
  if (!input.spf) return `SMTP_FROM domain ${fromDomain} has no SPF record authorising Google; recipients will reject or drop mail`;
  if (!/include:_spf\.google\.com/i.test(input.spf)) {
    return `SMTP_FROM domain ${fromDomain} SPF does not include _spf.google.com (sending via ${input.host}); recipients will reject or drop mail`;
  }
  return null;
}

async function spfOf(domain: string): Promise<string | null> {
  try {
    const rows = await dns.resolveTxt(domain);
    const spf = rows.map((r) => r.join("")).find((r) => /^v=spf1\b/i.test(r));
    return spf ?? null;
  } catch {
    return null;
  }
}

let verifyCache: { at: number; ok: boolean; error: string | null } | null = null;
let verifyFlight: Promise<void> | null = null;

/**
 * SMTP login + sender-domain check for the admin System Health card. Cached 10 minutes; never exposes credentials.
 * BUG-1931: an expired result is returned at once and re-checked in the background (one check at a time), so the
 * admin Overview never waits on the SMTP round trip (up to 10 s). Only the very first check (or force) waits.
 */
export async function verifyMail(force = false): Promise<{ configured: boolean; ok: boolean; error: string | null; checkedAt: string | null; host: string | null }> {
  if (!env.smtpHost) return { configured: false, ok: false, error: "SMTP_HOST is not set", checkedAt: null, host: null };
  if (force || !verifyCache) await checkMailOnce();
  else if (Date.now() - verifyCache.at > 10 * 60_000) void checkMailOnce();
  const result = verifyCache ?? { at: Date.now(), ok: false, error: "SMTP check failed" };
  return { configured: true, ok: result.ok, error: result.error, checkedAt: new Date(result.at).toISOString(), host: env.smtpHost };
}

function checkMailOnce(): Promise<void> {
  verifyFlight ??= checkMail().finally(() => {
    verifyFlight = null;
  });
  return verifyFlight;
}

async function checkMail(): Promise<void> {
  try {
    await Promise.race([
      transportOf().verify(),
      new Promise((_, reject) => setTimeout(() => reject(new Error("SMTP check timed out")), 10_000)),
    ]);
    const fromDomain = domainOf(addressOf(env.smtpFrom));
    const spf = fromDomain && !GOOGLE_MAIL_DOMAINS.has(fromDomain) ? await spfOf(fromDomain) : null;
    const issue = senderAuthIssue({ host: env.smtpHost, user: env.smtpUser, from: env.smtpFrom, spf });
    verifyCache = { at: Date.now(), ok: !issue, error: issue };
  } catch (err) {
    const raw = err instanceof Error ? err.message : String(err);
    verifyCache = { at: Date.now(), ok: false, error: raw.replace(/\S+@\S+/g, "***").slice(0, 160) };
  }
}

export async function sendMail(input: { to: string; subject: string; text: string; html?: string }): Promise<{
  delivered: boolean;
  messageId?: string;
  response?: string;
  accepted?: string[];
}> {
  if (!env.smtpHost) return { delivered: false };

  const info = await transportOf().sendMail({
    from: env.smtpFrom,
    to: input.to,
    subject: input.subject,
    text: input.text,
    ...(input.html ? { html: input.html } : {}),
  });
  const accepted = (info.accepted || []).map((item: unknown) => String(item));
  return {
    // "delivered" = the relay accepted this recipient (not proof of inbox delivery; see senderAuthIssue).
    delivered: accepted.length > 0,
    messageId: info.messageId,
    response: info.response,
    accepted,
  };
}
