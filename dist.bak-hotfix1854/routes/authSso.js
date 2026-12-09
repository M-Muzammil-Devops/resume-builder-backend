"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.clientIp = clientIp;
exports.ssoRoutes = ssoRoutes;
const appSettings_1 = require("../lib/appSettings");
const crypto_1 = require("crypto");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const env_1 = require("../config/env");
const redis_1 = require("../lib/redis");
const ephemeral_1 = require("../lib/ephemeral");
const loginGuard_1 = require("../lib/loginGuard");
const mailer_1 = require("../lib/mailer");
const emailTemplates_1 = require("../lib/emailTemplates");
const authTokens_1 = require("../lib/authTokens");
const urls_1 = require("../lib/urls");
const oauth_1 = require("../lib/oauth");
const magicCode_1 = require("../lib/magicCode");
const auth_1 = require("./auth");
/**
 * SSO + passwordless sign-in.
 *  - GET  /auth/providers                 which buttons the sign-in page shows
 *  - GET  /auth/oauth/:provider/start     302 to Google / Facebook (state + nonce + PKCE in Redis)
 *  - GET  /auth/oauth/:provider/callback  server-side code exchange, link/create user, 302 to /auth/callback#code=…
 *  - POST /auth/oauth/exchange            one-time handoff code -> normal JWT + refresh session
 *  - POST /auth/magic/request             email a 6-digit code (10 min, hashed, 5 tries, rate limited)
 *  - POST /auth/magic/verify              code -> session (creates the account on the sign-up flow)
 */
const STATE_TTL = 600;
const HANDOFF_TTL = 120;
const GENERIC_MAGIC = "If that email can receive a code, it is on its way. Check your inbox.";
function oauthConfig() {
    return {
        googleClientId: env_1.env.googleClientId,
        googleClientSecret: env_1.env.googleClientSecret,
        facebookAppId: env_1.env.facebookAppId,
        facebookAppSecret: env_1.env.facebookAppSecret,
        redirectBase: env_1.env.oauthRedirectBase,
        apiPublicPath: env_1.env.apiPublicPath,
    };
}
/** nginx is the only way in (backend listens on loopback) and overwrites X-Real-IP. */
function clientIp(request) {
    const ip = request.ip || "";
    if (/^(127\.|::1$|::ffff:127\.)/.test(ip)) {
        const real = String(request.headers["x-real-ip"] || "").trim();
        if (real && real.length <= 64 && /^[0-9a-fA-F:.]+$/.test(real))
            return real;
    }
    return ip;
}
function siteUrl(request) {
    return (0, auth_1.publicAppUrl)(request) || env_1.env.oauthRedirectBase;
}
function failRedirect(request, reply, code) {
    reply.header("Set-Cookie", (0, oauth_1.stateCookie)(oauthConfig(), null, true));
    return reply.redirect(`${(0, urls_1.joinUrl)(siteUrl(request), "login")}?oauth_error=${encodeURIComponent(code)}`, 302);
}
async function recordLogin(request, userId) {
    try {
        await prisma_1.prisma.loginEvent.create({
            data: { userId, ip: clientIp(request), userAgent: String(request.headers["user-agent"] || "").slice(0, 300) },
        });
    }
    catch (err) {
        request.log.warn({ err }, "login event skipped");
    }
}
/**
 * Find or create the user for a verified email. An account that was never verified may hold a
 * password chosen by someone else (pre-registration), so taking it over replaces that password
 * and ends every session.
 */
async function userForVerifiedEmail(request, email, name, allowCreate) {
    const existing = await prisma_1.prisma.user.findFirst({
        where: { email: { equals: email, mode: "insensitive" } },
        orderBy: { createdAt: "asc" },
    });
    if (existing) {
        if (!existing.emailVerifiedAt) {
            const passwordHash = await bcryptjs_1.default.hash((0, crypto_1.randomBytes)(24).toString("base64url"), 10);
            await prisma_1.prisma.user.update({ where: { id: existing.id }, data: { emailVerifiedAt: new Date(), passwordHash } });
            const sessionEpoch = await (0, authTokens_1.revokeUserSessions)(existing.id);
            return { user: { ...existing, emailVerifiedAt: new Date(), sessionEpoch }, created: false };
        }
        return { user: existing, created: false };
    }
    // Admin Settings: when new sign-ups are off, only existing accounts can sign in.
    if (!allowCreate)
        return { user: null, created: false };
    if (!(await (0, appSettings_1.registrationOpen)()))
        return { user: null, created: false, closed: true };
    const user = await prisma_1.prisma.user.create({
        data: {
            email,
            // Passwordless account: a random password nobody knows. "Forgot password" can set a real one.
            passwordHash: await bcryptjs_1.default.hash((0, crypto_1.randomBytes)(24).toString("base64url"), 10),
            name: (0, auth_1.cleanName)(name, email),
            role: "user",
            emailVerifiedAt: new Date(),
        },
    });
    await (0, auth_1.provisionNewUser)(user.id, request.log);
    await (0, redis_1.cacheDel)("admin:stats:v1");
    request.log.info({ userId: user.id }, "user created via passwordless/SSO");
    return { user, created: true };
}
async function finishLogin(app, request, user) {
    const fresh = await prisma_1.prisma.user.update({ where: { id: user.id }, data: { lastLoginAt: new Date() } });
    await recordLogin(request, fresh.id);
    await (0, redis_1.cacheDel)("admin:stats:v1");
    return (0, auth_1.sessionFor)(app, fresh);
}
async function fetchJson(url, init = {}) {
    const res = await fetch(url, { ...init, signal: AbortSignal.timeout(10_000) });
    const body = (await res.json().catch(() => null));
    return { ok: res.ok, status: res.status, body };
}
async function googleProfile(cfg, code, row) {
    const token = await fetchJson("https://oauth2.googleapis.com/token", {
        method: "POST",
        headers: { "Content-Type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
            code,
            client_id: cfg.googleClientId,
            client_secret: cfg.googleClientSecret,
            redirect_uri: (0, oauth_1.redirectUri)(cfg, "google"),
            grant_type: "authorization_code",
            code_verifier: row.verifier,
        }),
    });
    const idToken = typeof token.body?.id_token === "string" ? token.body.id_token : "";
    if (!token.ok || !idToken)
        return null;
    return (0, oauth_1.googleProfileFromIdToken)(idToken, { clientId: cfg.googleClientId, nonce: row.nonce });
}
async function facebookProfile(cfg, code) {
    const params = new URLSearchParams({
        client_id: cfg.facebookAppId,
        client_secret: cfg.facebookAppSecret,
        redirect_uri: (0, oauth_1.redirectUri)(cfg, "facebook"),
        code,
    });
    const token = await fetchJson(`${oauth_1.FACEBOOK_GRAPH}/oauth/access_token?${params}`);
    const accessToken = typeof token.body?.access_token === "string" ? token.body.access_token : "";
    if (!token.ok || !accessToken)
        return null;
    const me = await fetchJson(`${oauth_1.FACEBOOK_GRAPH}/me?${new URLSearchParams({
        fields: "id,name,email",
        access_token: accessToken,
        appsecret_proof: (0, oauth_1.appSecretProof)(accessToken, cfg.facebookAppSecret),
    })}`);
    const id = typeof me.body?.id === "string" ? me.body.id : "";
    if (!me.ok || !id)
        return null;
    const email = typeof me.body?.email === "string" ? me.body.email.trim().toLowerCase() : "";
    // Graph only returns `email` for an address the person confirmed with Facebook.
    return { providerUserId: id, email, emailVerified: Boolean(email), name: typeof me.body?.name === "string" ? me.body.name : "" };
}
async function ssoRoutes(app) {
    app.get("/auth/providers", async () => {
        const cfg = oauthConfig();
        return {
            google: (0, oauth_1.providerConfigured)(cfg, "google"),
            facebook: (0, oauth_1.providerConfigured)(cfg, "facebook"),
            email: (0, mailer_1.mailConfigured)(),
        };
    });
    app.get("/auth/oauth/:provider/start", async (request, reply) => {
        const { provider } = request.params;
        const cfg = oauthConfig();
        if (!(0, oauth_1.isOAuthProvider)(provider) || !(0, oauth_1.providerConfigured)(cfg, provider)) {
            return reply.code(404).send({ error: "This sign-in option is not available" });
        }
        if ((0, loginGuard_1.hitLimit)(`oauth:${clientIp(request)}`, 30, 15 * 60 * 1000)) {
            return failRedirect(request, reply, "rate_limited");
        }
        const query = request.query;
        const state = (0, oauth_1.randomToken)(32);
        const row = {
            provider,
            verifier: (0, oauth_1.randomToken)(48),
            nonce: (0, oauth_1.randomToken)(24),
            next: (0, oauth_1.safeNextPath)(query.next),
            intent: query.intent === "signup" ? "signup" : "login",
        };
        await (0, ephemeral_1.ephSet)(`auth:oauth:state:${(0, oauth_1.sha256)(state)}`, row, STATE_TTL);
        reply.header("Set-Cookie", (0, oauth_1.stateCookie)(cfg, state, true));
        reply.header("Cache-Control", "no-store");
        return reply.redirect((0, oauth_1.authorizeUrl)(cfg, provider, { state, nonce: row.nonce, verifier: row.verifier }), 302);
    });
    app.get("/auth/oauth/:provider/callback", async (request, reply) => {
        const { provider } = request.params;
        const cfg = oauthConfig();
        if (!(0, oauth_1.isOAuthProvider)(provider) || !(0, oauth_1.providerConfigured)(cfg, provider))
            return failRedirect(request, reply, "unavailable");
        const query = request.query;
        if (query.error)
            return failRedirect(request, reply, "cancelled");
        const state = typeof query.state === "string" ? query.state : "";
        const code = typeof query.code === "string" ? query.code : "";
        if (!state || !code || state.length > 200 || code.length > 2048)
            return failRedirect(request, reply, "invalid");
        // One-time state, bound to the browser that started the flow (login-CSRF protection).
        const row = await (0, ephemeral_1.ephTake)(`auth:oauth:state:${(0, oauth_1.sha256)(state)}`);
        const cookieState = (0, oauth_1.readCookie)(request.headers.cookie, oauth_1.OAUTH_STATE_COOKIE);
        if (!row || row.provider !== provider || cookieState !== state)
            return failRedirect(request, reply, "expired");
        let profile = null;
        try {
            profile = provider === "google" ? await googleProfile(cfg, code, row) : await facebookProfile(cfg, code);
        }
        catch (err) {
            request.log.warn({ provider, err: err instanceof Error ? err.message : String(err) }, "oauth exchange failed");
        }
        if (!profile)
            return failRedirect(request, reply, "provider");
        const linked = await prisma_1.prisma.oAuthAccount.findUnique({
            where: { provider_providerUserId: { provider, providerUserId: profile.providerUserId } },
            include: { user: true },
        });
        let userId = linked?.userId;
        if (linked) {
            await prisma_1.prisma.oAuthAccount.update({ where: { id: linked.id }, data: { lastUsedAt: new Date() } });
        }
        else {
            if (!profile.email || !profile.emailVerified)
                return failRedirect(request, reply, "email");
            const found = await userForVerifiedEmail(request, (0, auth_1.normalizeEmail)(profile.email), profile.name, true);
            if ("closed" in found && found.closed)
                return failRedirect(request, reply, "registration_closed");
            const user = found.user;
            if (!user)
                return failRedirect(request, reply, "email");
            await prisma_1.prisma.oAuthAccount.create({
                data: { provider, providerUserId: profile.providerUserId, userId: user.id, email: profile.email },
            });
            userId = user.id;
        }
        const handoff = (0, oauth_1.randomToken)(32);
        await (0, ephemeral_1.ephSet)(`auth:oauth:handoff:${(0, oauth_1.sha256)(handoff)}`, { userId }, HANDOFF_TTL);
        request.log.info({ userId, provider }, "oauth sign-in");
        reply.header("Set-Cookie", (0, oauth_1.stateCookie)(cfg, null, true));
        reply.header("Cache-Control", "no-store");
        // Fragment, not query: never reaches server logs or a Referer header.
        const fragment = new URLSearchParams({ code: handoff, ...(row.next ? { next: row.next } : {}) });
        return reply.redirect(`${(0, urls_1.joinUrl)(siteUrl(request), "auth/callback")}#${fragment}`, 302);
    });
    app.post("/auth/oauth/exchange", async (request, reply) => {
        const parsed = zod_1.z.object({ code: zod_1.z.string().min(20).max(200) }).safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: "This sign-in link has expired. Try again." });
        const row = await (0, ephemeral_1.ephTake)(`auth:oauth:handoff:${(0, oauth_1.sha256)(parsed.data.code)}`);
        if (!row)
            return reply.code(400).send({ error: "This sign-in link has expired. Try again." });
        const user = await prisma_1.prisma.user.findUnique({ where: { id: row.userId } });
        if (!user)
            return reply.code(400).send({ error: "This sign-in link has expired. Try again." });
        return finishLogin(app, request, user);
    });
    app.post("/auth/magic/request", async (request, reply) => {
        const parsed = zod_1.z
            .object({
            email: auth_1.emailField,
            intent: zod_1.z.enum(["login", "signup"]).optional(),
            name: zod_1.z.string().max(80).optional(),
        })
            .safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: "Enter a valid email" });
        if (!(0, mailer_1.mailConfigured)())
            return reply.code(503).send({ error: "Email sign-in is not available right now." });
        const email = (0, auth_1.normalizeEmail)(parsed.data.email);
        const intent = parsed.data.intent ?? "login";
        const ip = clientIp(request);
        const emailKey = (0, oauth_1.sha256)(email);
        const ipHits = await (0, ephemeral_1.ephIncr)(`auth:magic:ip:${(0, oauth_1.sha256)(ip)}`, magicCode_1.MAGIC_WINDOW_SECONDS);
        if (ipHits > magicCode_1.MAGIC_REQUESTS_PER_IP) {
            return reply.code(429).send({ error: "Too many code requests. Try again in 15 minutes." });
        }
        const emailHits = await (0, ephemeral_1.ephIncr)(`auth:magic:sent:${emailKey}`, magicCode_1.MAGIC_WINDOW_SECONDS);
        if (emailHits > magicCode_1.MAGIC_CODES_PER_EMAIL) {
            return reply.code(429).send({ error: "Too many codes for this email. Try again in 15 minutes." });
        }
        const user = await prisma_1.prisma.user.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
            select: { id: true },
        });
        let mail;
        if (!user && intent === "login") {
            // Same response either way; the inbox owner learns there is no account.
            mail = (0, emailTemplates_1.noAccountEmail)((0, urls_1.joinUrl)(siteUrl(request), "register"));
        }
        else {
            const code = (0, magicCode_1.generateMagicCode)();
            const row = {
                h: (0, magicCode_1.hashMagicCode)(env_1.env.jwtSecret, email, code),
                intent: user ? "login" : "signup",
                ...(parsed.data.name ? { name: parsed.data.name } : {}),
            };
            await (0, ephemeral_1.ephSet)(`auth:magic:code:${emailKey}`, row, magicCode_1.MAGIC_CODE_TTL_SECONDS);
            await (0, ephemeral_1.ephDel)(`auth:magic:tries:${emailKey}`);
            mail = (0, emailTemplates_1.magicCodeEmail)(code, { minutes: magicCode_1.MAGIC_CODE_TTL_SECONDS / 60, newAccount: !user });
        }
        try {
            const sent = await (0, mailer_1.sendMail)({ to: email, ...mail });
            request.log.info({ delivered: sent.delivered, intent, messageId: sent.messageId, smtp: sent.response }, "magic code email attempted");
        }
        catch (err) {
            request.log.warn({ ...(0, emailTemplates_1.mailErrorMeta)(err) }, "magic code email failed");
        }
        return { ok: true, message: GENERIC_MAGIC };
    });
    app.post("/auth/magic/verify", async (request, reply) => {
        const parsed = zod_1.z.object({ email: auth_1.emailField, code: zod_1.z.string().max(20) }).safeParse(request.body);
        const invalid = "That code is wrong or has expired. Check the latest email or request a new code.";
        if (!parsed.success)
            return reply.code(400).send({ error: invalid });
        const email = (0, auth_1.normalizeEmail)(parsed.data.email);
        const code = (0, magicCode_1.normalizeMagicCode)(parsed.data.code);
        const emailKey = (0, oauth_1.sha256)(email);
        if ((0, loginGuard_1.hitLimit)(`magic-verify:${clientIp(request)}`, 30, 15 * 60 * 1000)) {
            return reply.code(429).send({ error: "Too many attempts. Try again in 15 minutes." });
        }
        const row = await (0, ephemeral_1.ephGet)(`auth:magic:code:${emailKey}`);
        if (!row)
            return reply.code(400).send({ error: invalid });
        const tries = await (0, ephemeral_1.ephIncr)(`auth:magic:tries:${emailKey}`, magicCode_1.MAGIC_CODE_TTL_SECONDS);
        if (tries > magicCode_1.MAGIC_CODE_MAX_ATTEMPTS) {
            await (0, ephemeral_1.ephDel)(`auth:magic:code:${emailKey}`, `auth:magic:tries:${emailKey}`);
            return reply.code(429).send({ error: "Too many wrong codes. Request a new code." });
        }
        if (!(0, magicCode_1.magicCodeMatches)(env_1.env.jwtSecret, email, code, row.h)) {
            const left = magicCode_1.MAGIC_CODE_MAX_ATTEMPTS - tries;
            if (left <= 0)
                await (0, ephemeral_1.ephDel)(`auth:magic:code:${emailKey}`, `auth:magic:tries:${emailKey}`);
            return reply.code(400).send({
                error: left > 0 ? `That code is wrong. ${left} ${left === 1 ? "try" : "tries"} left.` : "Too many wrong codes. Request a new code.",
                attemptsLeft: Math.max(0, left),
            });
        }
        // Single use: a correct code is consumed before the session is issued.
        const taken = await (0, ephemeral_1.ephTake)(`auth:magic:code:${emailKey}`);
        await (0, ephemeral_1.ephDel)(`auth:magic:tries:${emailKey}`);
        if (!taken || taken.h !== row.h)
            return reply.code(400).send({ error: invalid });
        const found = await userForVerifiedEmail(request, email, row.name || "", row.intent === "signup");
        if ("closed" in found && found.closed) {
            return reply.code(403).send({ error: "New sign-ups are paused right now. Please try again later.", code: "REGISTRATION_CLOSED" });
        }
        const { user, created } = found;
        if (!user)
            return reply.code(400).send({ error: invalid });
        request.log.info({ userId: user.id, created }, "magic code sign-in");
        const session = await finishLogin(app, request, user);
        return { ...session, created };
    });
}
