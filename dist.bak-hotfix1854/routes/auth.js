"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_COOKIE = exports.emailField = void 0;
exports.clientMeta = clientMeta;
exports.normalizeEmail = normalizeEmail;
exports.cleanName = cleanName;
exports.publicAppUrl = publicAppUrl;
exports.adminCookie = adminCookie;
exports.provisionNewUser = provisionNewUser;
exports.accountBlockedError = accountBlockedError;
exports.sessionFor = sessionFor;
exports.authRoutes = authRoutes;
const appSettings_1 = require("../lib/appSettings");
const crypto_1 = require("crypto");
const bcryptjs_1 = __importDefault(require("bcryptjs"));
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const shared_1 = require("../shared");
const redis_1 = require("../lib/redis");
const env_1 = require("../config/env");
const authTokens_1 = require("../lib/authTokens");
const loginGuard_1 = require("../lib/loginGuard");
const mailer_1 = require("../lib/mailer");
const emailTemplates_1 = require("../lib/emailTemplates");
const passwordPolicy_1 = require("../lib/passwordPolicy");
const publicUrl_1 = require("../lib/publicUrl");
const urls_1 = require("../lib/urls");
const adminAuth_1 = require("../lib/adminAuth");
require("../lib/zodMessages"); // BUG-1630
const pdfSign_1 = require("../lib/pdfSign");
const locationFields = {
    location: zod_1.z.string().max(120).optional(),
    country: zod_1.z.string().max(80).optional(),
    city: zod_1.z.string().max(80).optional(),
};
exports.emailField = zod_1.z
    .string()
    .trim()
    .max(254)
    .email()
    .refine((value) => {
    const domain = value.split("@")[1] || "";
    const parts = domain.split(".");
    return parts.length >= 2 && parts.every((part) => part.length > 0);
}, "Enter a valid email");
function clientMeta(request) {
    const ua = String(request.headers["user-agent"] || "").slice(0, 300);
    return { ua, ip: request.ip };
}
function normalizeEmail(email) {
    return email.trim().toLowerCase();
}
function cleanName(name, email) {
    const stripped = (name || "").replace(/<[^>]*>/g, "").replace(/[<>]/g, "").trim();
    return stripped.slice(0, 80) || email.split("@")[0];
}
function authInputError(error) {
    const issue = error.issues[0];
    const field = issue?.path[0];
    if (field === "email")
        return "Enter a valid email";
    if (field === "name")
        return "Name must be 80 characters or less";
    if (field === "password")
        return issue?.message || passwordPolicy_1.PASSWORD_HINT;
    return issue?.message || "Check your details and try again";
}
function publicAppUrl(request) {
    return (0, publicUrl_1.resolvePublicAppUrl)({
        appUrl: env_1.env.appUrl,
        fallback: env_1.env.frontendUrl,
        forwardedHost: String(request.headers["x-forwarded-host"] || ""),
        forwardedProto: String(request.headers["x-forwarded-proto"] || ""),
        host: String(request.headers.host || ""),
    });
}
const passwordField = zod_1.z.string().max(128).superRefine((value, ctx) => {
    const message = (0, passwordPolicy_1.passwordError)(value);
    if (message)
        ctx.addIssue({ code: zod_1.z.ZodIssueCode.custom, message });
});
/**
 * BUG-1221: the admin console server guard reads the access token from this cookie.
 * It is set only by the API for an admin session: HttpOnly (no JS access), Secure,
 * SameSite=Strict, scoped to /admin pages, and living no longer than the access token.
 */
exports.ADMIN_COOKIE = "rb_admin_at";
function adminCookie(token) {
    const base = `${exports.ADMIN_COOKIE}=${token ? encodeURIComponent(token) : ""}; Path=/admin; HttpOnly; Secure; SameSite=Strict`;
    return token ? `${base}; Max-Age=900` : `${base}; Max-Age=0`;
}
const GENERIC_RESET = "If an account exists for that email, we sent a reset link.";
async function provisionNewUser(userId, log) {
    try {
        await prisma_1.prisma.autoApplyCredit.create({
            data: { userId, remaining: 50 },
        });
        await prisma_1.prisma.autoApplyConfig.create({
            data: {
                userId,
                roles: ["DevOps Engineer", "SRE"],
                locations: ["Remote", "Pakistan"],
                remote: true,
            },
        });
    }
    catch (err) {
        log.warn({ err }, "auto-apply defaults skipped");
    }
    try {
        const sample = (0, shared_1.createSampleDevopsResume)();
        await prisma_1.prisma.resume.create({
            data: {
                userId,
                title: sample.title,
                templateId: sample.templateId,
                layoutKey: sample.layoutKey,
                content: sample.content,
                design: sample.design,
            },
        });
    }
    catch (err) {
        log.warn({ err }, "sample resume skipped");
    }
}
/** Automatic resends (unverified login, repeat sign-up) wait this long after the last link. */
const AUTO_RESEND_MINUTES = 10;
/**
 * BUG-1407: `force` is for an explicit sign-up or "resend" click. Automatic triggers skip the
 * send while a recent link exists, so a login attempt never floods the inbox.
 */
async function sendVerification(request, user, opts = {}) {
    if (!opts.force && (await (0, authTokens_1.recentAuthToken)(user.id, "verify", AUTO_RESEND_MINUTES))) {
        request.log.info({ email: user.email }, "verification email skipped: recent link still valid");
        return { delivered: false, skipped: true };
    }
    const token = await (0, authTokens_1.issueAuthToken)(user.id, "verify", 24);
    const link = `${(0, urls_1.joinUrl)(publicAppUrl(request), "verify-email")}?token=${encodeURIComponent(token)}`;
    const mail = (0, emailTemplates_1.verifyEmail)(link);
    try {
        const sent = await (0, mailer_1.sendMail)({ to: user.email, ...mail });
        request.log.info({ email: user.email, delivered: sent.delivered, messageId: sent.messageId, smtp: sent.response }, "verification email attempted");
        return { delivered: sent.delivered };
    }
    catch (err) {
        request.log.warn({ email: user.email, ...(0, emailTemplates_1.mailErrorMeta)(err) }, "verification email failed");
        return { delivered: false };
    }
}
async function sendReset(request, user) {
    const token = await (0, authTokens_1.issueAuthToken)(user.id, "reset", 1);
    const link = `${(0, urls_1.joinUrl)(publicAppUrl(request), "reset-password")}?token=${encodeURIComponent(token)}`;
    const mail = (0, emailTemplates_1.resetEmail)(link);
    try {
        const sent = await (0, mailer_1.sendMail)({ to: user.email, ...mail });
        request.log.info({ email: user.email, delivered: sent.delivered, messageId: sent.messageId, smtp: sent.response }, "reset email attempted");
        return { delivered: sent.delivered };
    }
    catch (err) {
        request.log.warn({ email: user.email, ...(0, emailTemplates_1.mailErrorMeta)(err) }, "reset email failed");
        return { delivered: false };
    }
}
/** Thrown for suspended / deleted accounts; the error handler turns it into a 403 with this message. */
function accountBlockedError(status) {
    return Object.assign(new Error(status === "SUSPENDED" ? "This account is suspended. Contact support to restore access." : "This account has been closed."), { statusCode: 403 });
}
async function sessionFor(app, user) {
    const status = user.status ?? (await prisma_1.prisma.user.findUnique({ where: { id: user.id }, select: { status: true } }))?.status ?? "ACTIVE";
    if (status !== "ACTIVE")
        throw accountBlockedError(status);
    const jti = (0, crypto_1.randomBytes)(9).toString("base64url");
    const token = app.jwt.sign({ userId: user.id, email: user.email, role: user.role, jti, epoch: user.sessionEpoch ?? 0 }, { expiresIn: "15m" });
    const refreshToken = await (0, authTokens_1.issueRefreshToken)(user.id);
    return {
        token,
        refreshToken,
        expiresIn: 900,
        user: {
            id: user.id,
            email: user.email,
            name: user.name,
            role: user.role,
            location: user.location ?? null,
            country: user.country ?? null,
        },
    };
}
async function authRoutes(app) {
    app.post("/auth/register", async (request, reply) => {
        const { ip } = clientMeta(request);
        if ((0, loginGuard_1.hitLimit)(`register:${ip}`, 8, 15 * 60 * 1000)) {
            return reply.code(429).send({ error: "Too many signups. Try again in 15 minutes." });
        }
        const parsed = zod_1.z
            .object({
            email: exports.emailField,
            password: passwordField,
            name: zod_1.z.string().max(80).optional(),
            ...locationFields,
        })
            .safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: authInputError(parsed.error) });
        }
        const body = parsed.data;
        const email = normalizeEmail(body.email);
        const existing = await prisma_1.prisma.user.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
        });
        if (existing) {
            if (!existing.emailVerifiedAt) {
                await sendVerification(request, existing);
                return reply.code(409).send({
                    error: "Email already registered. Check your inbox to verify it.",
                });
            }
            return reply.code(409).send({ error: "Email already registered" });
        }
        if (!(await (0, appSettings_1.registrationOpen)())) {
            return reply.code(403).send({ error: "New sign-ups are paused right now. Please try again later.", code: "REGISTRATION_CLOSED" });
        }
        const passwordHash = await bcryptjs_1.default.hash(body.password, 10);
        const user = await prisma_1.prisma.user.create({
            data: {
                email,
                passwordHash,
                name: cleanName(body.name, email),
                role: "user",
                location: body.location || body.city || null,
                country: body.country || null,
            },
        });
        await sendVerification(request, user, { force: true });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        request.log.info({ userId: user.id, email: user.email }, "user registered, awaiting verification");
        return reply.code(201).send({
            needsVerification: true,
            email: user.email,
            message: "Check your inbox to verify your email.",
        });
    });
    app.post("/auth/resend-verification", async (request, reply) => {
        const { ip } = clientMeta(request);
        const parsed = zod_1.z.object({ email: exports.emailField }).safeParse(request.body);
        const email = parsed.success ? normalizeEmail(parsed.data.email) : "";
        if ((0, loginGuard_1.hitLimit)(`resend:${email || ip}`, 5, 15 * 60 * 1000)) {
            return reply.code(429).send({ error: "Too many requests. Try again in 15 minutes." });
        }
        if (email) {
            const user = await prisma_1.prisma.user.findFirst({
                where: { email: { equals: email, mode: "insensitive" } },
            });
            if (user && !user.emailVerifiedAt)
                await sendVerification(request, user, { force: true });
        }
        return { ok: true };
    });
    app.post("/auth/verify-email", async (request, reply) => {
        const parsed = zod_1.z.object({ token: zod_1.z.string().min(20) }).safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: "This verification link is invalid or has expired" });
        }
        const row = await (0, authTokens_1.consumeAuthToken)(parsed.data.token, "verify");
        if (!row) {
            return reply.code(400).send({ error: "This verification link is invalid or has expired" });
        }
        // One link verified the account; any other outstanding verify links stop working.
        await (0, authTokens_1.invalidateAuthTokens)(row.userId, "verify");
        const user = await prisma_1.prisma.user.update({
            where: { id: row.userId },
            data: { emailVerifiedAt: new Date(), lastLoginAt: new Date() },
        });
        const resumeCount = await prisma_1.prisma.resume.count({ where: { userId: user.id } });
        if (resumeCount === 0)
            await provisionNewUser(user.id, request.log);
        const { ua, ip } = clientMeta(request);
        try {
            await prisma_1.prisma.loginEvent.create({
                data: { userId: user.id, ip, userAgent: ua },
            });
        }
        catch (err) {
            request.log.warn({ err }, "login event skipped");
        }
        request.log.info({ userId: user.id, email: user.email }, "email verified");
        return await sessionFor(app, user);
    });
    app.post("/auth/refresh", async (request, reply) => {
        const parsed = zod_1.z.object({ refreshToken: zod_1.z.string().min(20).max(200) }).safeParse(request.body);
        if (!parsed.success)
            return reply.code(401).send({ error: "Unauthorized" });
        const row = await (0, authTokens_1.consumeAuthToken)(parsed.data.refreshToken, "refresh");
        if (!row)
            return reply.code(401).send({ error: "Unauthorized" });
        const user = await prisma_1.prisma.user.findUnique({ where: { id: row.userId } });
        if (!user)
            return reply.code(401).send({ error: "Unauthorized" });
        return await sessionFor(app, user);
    });
    app.post("/auth/logout", async (request, reply) => {
        reply.header("Set-Cookie", adminCookie(null));
        const parsed = zod_1.z.object({ refreshToken: zod_1.z.string().max(200).optional() }).safeParse(request.body ?? {});
        if (parsed.success && parsed.data.refreshToken) {
            await (0, authTokens_1.revokeRefreshToken)(parsed.data.refreshToken);
        }
        try {
            await request.jwtVerify();
            if (request.user.jti)
                await (0, authTokens_1.revokeAccessJti)(request.user.jti);
        }
        catch {
            /* an expired access token still revokes the refresh token above */
        }
        return { ok: true };
    });
    app.post("/auth/forgot-password", async (request, reply) => {
        const { ip } = clientMeta(request);
        if ((0, loginGuard_1.hitLimit)(`forgot:${ip}`, 5, 15 * 60 * 1000)) {
            return reply.code(429).send({ error: "Too many reset requests. Try again in 15 minutes." });
        }
        const parsed = zod_1.z.object({ email: exports.emailField }).safeParse(request.body);
        // BUG-1406: a missing or malformed email is a 400; a valid one always gets the generic reply.
        if (!parsed.success)
            return reply.code(400).send({ error: "Enter a valid email" });
        {
            const email = normalizeEmail(parsed.data.email);
            const user = await prisma_1.prisma.user.findFirst({
                where: { email: { equals: email, mode: "insensitive" } },
            });
            if (user)
                await sendReset(request, user);
        }
        return { ok: true, message: GENERIC_RESET };
    });
    app.post("/auth/reset-password", async (request, reply) => {
        const parsed = zod_1.z
            .object({
            token: zod_1.z.string().min(20),
            password: passwordField,
        })
            .safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: authInputError(parsed.error) || "Check your details and try again" });
        }
        const row = await (0, authTokens_1.consumeAuthToken)(parsed.data.token, "reset");
        if (!row) {
            return reply.code(400).send({ error: "This reset link is invalid or has expired" });
        }
        const passwordHash = await bcryptjs_1.default.hash(parsed.data.password, 10);
        await prisma_1.prisma.user.update({
            where: { id: row.userId },
            data: { passwordHash },
        });
        await (0, authTokens_1.revokeUserSessions)(row.userId);
        await (0, authTokens_1.invalidateAuthTokens)(row.userId, "reset");
        request.log.info({ userId: row.userId }, "password reset");
        return { ok: true };
    });
    /**
     * One login flow for both doors. adminOnly=true is the admin console sign-in:
     * a correct password on a non-admin account gets 403 and no session at all.
     */
    const loginHandler = (adminOnly) => async (request, reply) => {
        const parsed = zod_1.z
            .object({
            email: exports.emailField,
            password: zod_1.z.string().min(1).max(128),
            ...locationFields,
        })
            .safeParse(request.body);
        if (!parsed.success) {
            return reply.code(400).send({ error: authInputError(parsed.error) });
        }
        const body = parsed.data;
        const email = normalizeEmail(body.email);
        const { ua, ip } = clientMeta(request);
        if ((0, loginGuard_1.hitLimit)(`login:${email}`, 20, 15 * 60 * 1000) || (0, loginGuard_1.loginBlocked)(email)) {
            return reply.code(429).send({ error: "Too many attempts. Try again in 15 minutes." });
        }
        const user = await prisma_1.prisma.user.findFirst({
            where: { email: { equals: email, mode: "insensitive" } },
            orderBy: { createdAt: "asc" },
        });
        if (!user || !(await bcryptjs_1.default.compare(body.password, user.passwordHash))) {
            (0, loginGuard_1.recordLoginFailure)(email);
            request.log.warn({ email }, "login failed");
            return reply.code(401).send({ error: "Invalid credentials" });
        }
        if (user.status !== "ACTIVE") {
            (0, loginGuard_1.clearLoginFailures)(email);
            request.log.warn({ userId: user.id, status: user.status }, "login refused: account not active");
            return reply.code(403).send({ error: accountBlockedError(user.status).message, code: `ACCOUNT_${user.status}` });
        }
        if (adminOnly && !(await (0, adminAuth_1.hasAdminAccess)(user))) {
            (0, loginGuard_1.clearLoginFailures)(email);
            request.log.warn({ userId: user.id }, "admin login refused: not an admin");
            return reply.code(403).send({
                error: "This account is not an admin. Use the user sign-in at /login.",
                code: "NOT_ADMIN",
            });
        }
        if (!user.emailVerifiedAt) {
            await sendVerification(request, user);
            return reply.code(403).send({
                error: "Verify your email before signing in. Check your inbox for the link.",
            });
        }
        (0, loginGuard_1.clearLoginFailures)(email);
        const now = new Date();
        await prisma_1.prisma.user.update({
            where: { id: user.id },
            data: {
                lastLoginAt: now,
                ...(body.location ? { location: body.location } : {}),
                ...(body.country ? { country: body.country } : {}),
            },
        });
        try {
            await prisma_1.prisma.loginEvent.create({
                data: {
                    userId: user.id,
                    ip,
                    country: body.country || user.country,
                    city: body.city || null,
                    userAgent: ua,
                },
            });
        }
        catch (err) {
            request.log.warn({ err }, "login event skipped");
        }
        await (0, redis_1.cacheDel)("admin:stats:v1");
        request.log.info({ userId: user.id, role: user.role, adminOnly }, "user login");
        const session = await sessionFor(app, {
            ...user,
            location: body.location || user.location,
            country: body.country || user.country,
        });
        if (adminOnly)
            reply.header("Set-Cookie", adminCookie(session.token));
        return session;
    };
    app.post("/auth/login", loginHandler(false));
    app.post("/auth/admin/login", loginHandler(true));
    /** Re-issue the admin console cookie for the current (e.g. refreshed) admin access token. */
    app.post("/auth/admin/session", { preHandler: [app.authenticate] }, async (request, reply) => {
        const user = await prisma_1.prisma.user.findUnique({ where: { id: request.user.userId }, select: { id: true, email: true, role: true, status: true } });
        if (!user || !(await (0, adminAuth_1.hasAdminAccess)(user))) {
            reply.header("Set-Cookie", adminCookie(null));
            return reply.code(403).send({ error: "Admin access required" });
        }
        const token = String(request.headers.authorization || "").replace(/^Bearer\s+/i, "");
        reply.header("Set-Cookie", adminCookie(token));
        return { ok: true };
    });
    app.get("/auth/me", { preHandler: [app.authenticate] }, async (request) => {
        const user = await prisma_1.prisma.user.findUnique({
            where: { id: request.user.userId },
            select: {
                id: true,
                email: true,
                name: true,
                role: true,
                location: true,
                country: true,
                lastLoginAt: true,
                emailVerifiedAt: true,
            },
        });
        return { user };
    });
    app.post("/auth/demo", async (request, reply) => {
        // Demo login is disabled unless SEED_DEMO_USER=true and DEMO_PASSWORD is set.
        if (!env_1.env.seedDemoUser || env_1.env.demoPassword.length < 8)
            return reply.code(404).send({ error: "Not found" });
        const email = "demo@resume.local";
        let user = await prisma_1.prisma.user.findUnique({ where: { email } });
        if (!user) {
            user = await prisma_1.prisma.user.create({
                data: {
                    email,
                    passwordHash: await bcryptjs_1.default.hash(env_1.env.demoPassword, 10),
                    name: "Demo User",
                    role: "user",
                    emailVerifiedAt: new Date(),
                    lastLoginAt: new Date(),
                },
            });
            await provisionNewUser(user.id, request.log);
        }
        else {
            user = await prisma_1.prisma.user.update({
                where: { id: user.id },
                data: { lastLoginAt: new Date(), emailVerifiedAt: user.emailVerifiedAt || new Date() },
            });
        }
        request.log.info({ userId: user.id }, "demo login");
        return await sessionFor(app, user);
    });
    app.patch("/auth/profile", { preHandler: [app.authenticate] }, async (request, reply) => {
        const parsed = zod_1.z.object({ name: zod_1.z.string().trim().min(1).max(80) }).safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: "Enter a name of 80 characters or less" });
        const user = await prisma_1.prisma.user.update({
            where: { id: request.user.userId },
            data: { name: cleanName(parsed.data.name, request.user.email) },
            select: { id: true, email: true, name: true, role: true },
        });
        return { user };
    });
    app.post("/auth/change-password", { preHandler: [app.authenticate] }, async (request, reply) => {
        const parsed = zod_1.z
            .object({ currentPassword: zod_1.z.string().min(1).max(128), password: passwordField })
            .safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: authInputError(parsed.error) });
        const user = await prisma_1.prisma.user.findUnique({ where: { id: request.user.userId } });
        if (!user || !(await bcryptjs_1.default.compare(parsed.data.currentPassword, user.passwordHash))) {
            return reply.code(400).send({ error: "Current password is wrong" });
        }
        const passwordHash = await bcryptjs_1.default.hash(parsed.data.password, 10);
        await prisma_1.prisma.user.update({ where: { id: user.id }, data: { passwordHash } });
        const sessionEpoch = await (0, authTokens_1.revokeUserSessions)(user.id);
        return await sessionFor(app, { ...user, sessionEpoch });
    });
    app.delete("/auth/account", { preHandler: [app.authenticate] }, async (request, reply) => {
        const parsed = zod_1.z.object({ password: zod_1.z.string().min(1).max(128) }).safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: "Enter your password to delete the account" });
        const user = await prisma_1.prisma.user.findUnique({ where: { id: request.user.userId } });
        if (!user || !(await bcryptjs_1.default.compare(parsed.data.password, user.passwordHash))) {
            return reply.code(400).send({ error: "Password is wrong" });
        }
        if (user.role === "admin")
            return reply.code(403).send({ error: "The admin account cannot be deleted here" });
        await prisma_1.prisma.user.delete({ where: { id: user.id } });
        await (0, pdfSign_1.deleteSigningKeys)(user.id).catch((err) => request.log.warn({ err: String(err).slice(0, 120) }, "signing key cleanup failed")); // BUG-1736
        return { ok: true };
    });
}
