"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.SES_RELAY = void 0;
exports.mailConfigured = mailConfigured;
exports.addressOf = addressOf;
exports.domainOf = domainOf;
exports.senderAuthIssue = senderAuthIssue;
exports.verifyMail = verifyMail;
exports.sendMail = sendMail;
const node_dns_1 = require("node:dns");
const nodemailer_1 = __importDefault(require("nodemailer"));
const env_1 = require("../config/env");
function mailConfigured() {
    return Boolean(env_1.env.smtpHost);
}
/** One transport for the process (was rebuilt on every send). Reset when settings change in tests. */
let transportCache = null;
function transportOf() {
    const key = [env_1.env.smtpHost, env_1.env.smtpPort, env_1.env.smtpUser, env_1.env.smtpRequireTls].join("|");
    if (transportCache && transportCache.key === key)
        return transportCache.t;
    const t = nodemailer_1.default.createTransport({
        host: env_1.env.smtpHost,
        port: env_1.env.smtpPort,
        secure: env_1.env.smtpPort === 465,
        requireTLS: env_1.env.smtpPort !== 465 && env_1.env.smtpRequireTls,
        auth: env_1.env.smtpUser ? { user: env_1.env.smtpUser, pass: env_1.env.smtpPass } : undefined,
        connectionTimeout: 15000,
        greetingTimeout: 15000,
        socketTimeout: 20000,
    });
    transportCache = { key, t };
    return t;
}
/** Bare address out of `"Name" <a@b.c>` or `a@b.c`. */
function addressOf(from) {
    const m = /<([^>]+)>/.exec(from);
    return (m ? m[1] : from).trim().replace(/^['"]|['"]$/g, "").toLowerCase();
}
function domainOf(address) {
    const at = address.lastIndexOf("@");
    return at < 0 ? "" : address.slice(at + 1).toLowerCase();
}
const GOOGLE_RELAYS = /(^|\.)(gmail|googlemail|google)\.com$/i;
const GOOGLE_MAIL_DOMAINS = new Set(["gmail.com", "googlemail.com"]);
/** Amazon SES SMTP endpoints (email-smtp.<region>.amazonaws.com). */
exports.SES_RELAY = /^email-smtp(-fips)?\.[a-z0-9-]+\.amazonaws\.com$/i;
/**
 * Sender-authentication check. Gmail's relay answers "250 OK" even when the receiving side will
 * later drop or bounce the message, so a green SMTP login is not proof mail arrives.
 * Returns a human-readable problem, or null when the From domain can pass SPF for this relay.
 * `spf` is the From domain's SPF TXT record (null = none / lookup failed).
 */
function senderAuthIssue(input) {
    const fromAddr = addressOf(input.from);
    const fromDomain = domainOf(fromAddr);
    if (!fromDomain)
        return "SMTP_FROM has no valid email address";
    // SES: the From domain is a verified SES identity signed with Easy DKIM (aligned), and the default
    // MAIL FROM (amazonses.com) passes SPF on its own, so no SPF include is needed on the From domain.
    if (exports.SES_RELAY.test(input.host))
        return null;
    if (!GOOGLE_RELAYS.test(input.host))
        return null; // only the Google relay is SPF-checked here
    if (GOOGLE_MAIL_DOMAINS.has(fromDomain)) {
        const userAddr = input.user.toLowerCase();
        return userAddr && userAddr !== fromAddr
            ? "SMTP_FROM is a Gmail address other than SMTP_USER; Gmail rewrites it unless it is a verified alias"
            : null;
    }
    // Custom domain sent through Google: its SPF must authorise Google, or Gmail drops the mail.
    if (!input.spf)
        return `SMTP_FROM domain ${fromDomain} has no SPF record authorising Google; recipients will reject or drop mail`;
    if (!/include:_spf\.google\.com/i.test(input.spf)) {
        return `SMTP_FROM domain ${fromDomain} SPF does not include _spf.google.com (sending via ${input.host}); recipients will reject or drop mail`;
    }
    return null;
}
async function spfOf(domain) {
    try {
        const rows = await node_dns_1.promises.resolveTxt(domain);
        const spf = rows.map((r) => r.join("")).find((r) => /^v=spf1\b/i.test(r));
        return spf ?? null;
    }
    catch {
        return null;
    }
}
let verifyCache = null;
/** SMTP login + sender-domain check for the admin System Health card. Cached 10 minutes; never exposes credentials. */
async function verifyMail(force = false) {
    if (!env_1.env.smtpHost)
        return { configured: false, ok: false, error: "SMTP_HOST is not set", checkedAt: null, host: null };
    if (force || !verifyCache || Date.now() - verifyCache.at > 10 * 60_000) {
        try {
            await Promise.race([
                transportOf().verify(),
                new Promise((_, reject) => setTimeout(() => reject(new Error("SMTP check timed out")), 10_000)),
            ]);
            const fromDomain = domainOf(addressOf(env_1.env.smtpFrom));
            const spf = fromDomain && !GOOGLE_MAIL_DOMAINS.has(fromDomain) ? await spfOf(fromDomain) : null;
            const issue = senderAuthIssue({ host: env_1.env.smtpHost, user: env_1.env.smtpUser, from: env_1.env.smtpFrom, spf });
            verifyCache = { at: Date.now(), ok: !issue, error: issue };
        }
        catch (err) {
            const raw = err instanceof Error ? err.message : String(err);
            verifyCache = { at: Date.now(), ok: false, error: raw.replace(/\S+@\S+/g, "***").slice(0, 160) };
        }
    }
    return { configured: true, ok: verifyCache.ok, error: verifyCache.error, checkedAt: new Date(verifyCache.at).toISOString(), host: env_1.env.smtpHost };
}
async function sendMail(input) {
    if (!env_1.env.smtpHost)
        return { delivered: false };
    const info = await transportOf().sendMail({
        from: env_1.env.smtpFrom,
        to: input.to,
        subject: input.subject,
        text: input.text,
        ...(input.html ? { html: input.html } : {}),
    });
    const accepted = (info.accepted || []).map((item) => String(item));
    return {
        // "delivered" = the relay accepted this recipient (not proof of inbox delivery; see senderAuthIssue).
        delivered: accepted.length > 0,
        messageId: info.messageId,
        response: info.response,
        accepted,
    };
}
