"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const appSettings_1 = require("./lib/appSettings");
require("dotenv/config");
const fastify_1 = __importDefault(require("fastify"));
const cors_1 = __importDefault(require("@fastify/cors"));
const jwt_1 = __importDefault(require("@fastify/jwt"));
const multipart_1 = __importDefault(require("@fastify/multipart"));
const static_1 = __importDefault(require("@fastify/static"));
const path_1 = __importDefault(require("path"));
const authTokens_1 = require("./lib/authTokens");
const env_1 = require("./config/env");
const prisma_1 = require("./prisma");
const redis_1 = require("./lib/redis");
const uploads_1 = require("./lib/uploads");
const httpErrors_1 = require("./lib/httpErrors");
const auth_1 = require("./routes/auth");
const authSso_1 = require("./routes/authSso");
const resumes_1 = require("./routes/resumes");
const userDashboard_1 = require("./routes/userDashboard");
const ai_1 = require("./routes/ai");
const templates_1 = require("./routes/templates");
const jobs_1 = require("./routes/jobs");
const export_1 = require("./routes/export");
const ats_1 = require("./routes/ats");
const companies_1 = require("./routes/companies");
const locations_1 = require("./routes/locations");
const admin_1 = require("./routes/admin");
const coverLetters_1 = require("./routes/coverLetters");
const activity_1 = require("./routes/activity");
const adminPdf_1 = require("./routes/adminPdf");
const pdfTools_1 = require("./routes/pdfTools");
const pdfServer_1 = require("./lib/pdfServer");
const audio_1 = require("./routes/audio");
const contact_1 = require("./routes/contact");
const adminV2_1 = require("./routes/adminV2");
const version_1 = require("./routes/version");
const requestStats_1 = require("./lib/requestStats");
const service_1 = require("./lib/audio/service");
const config_1 = require("./lib/audio/config");
const pdfSign_1 = require("./lib/pdfSign");
async function main() {
    (0, env_1.assertEnv)();
    (0, uploads_1.ensureUploadDirs)();
    const app = (0, fastify_1.default)({
        // request.ip = the client address nginx puts in X-Forwarded-For; only the loopback hop is trusted.
        trustProxy: env_1.env.trustProxy,
        logger: {
            level: env_1.env.logLevel,
            timestamp: () => `,"time":"${new Date().toISOString()}"`,
        },
    });
    await (0, redis_1.initRedis)(app.log);
    (0, httpErrors_1.registerErrorHandler)(app);
    // BUG-1403: API responses are never MIME-sniffed, and JSON (often per-user data) is never cached.
    app.addHook("onSend", async (_request, reply, payload) => {
        reply.header("X-Content-Type-Options", "nosniff");
        const type = String(reply.getHeader("content-type") || "");
        if (type.includes("application/json") && !reply.getHeader("cache-control")) {
            reply.header("Cache-Control", "no-store");
        }
        return payload;
    });
    const allowedOrigins = new Set([env_1.env.corsOrigin, env_1.env.appUrl, env_1.env.frontendUrl]
        .flatMap((value) => value.split(","))
        .map((value) => value.trim().replace(/\/+$/, ""))
        .filter((value) => value && !/^https?:\/\/(localhost|127\.0\.0\.1)(:|\/|$)/.test(value) || value === env_1.env.corsOrigin));
    await app.register(cors_1.default, {
        origin: (origin, callback) => {
            if (!origin || allowedOrigins.has(origin)) {
                callback(null, true);
                return;
            }
            callback(null, false);
        },
        credentials: true,
        methods: ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE", "OPTIONS"],
        allowedHeaders: ["Content-Type", "Authorization"],
    });
    // BUG-1502: @fastify/jwt 10 (fast-jwt 6.3.4+); only HS256 is ever signed or accepted (no alg confusion / "none").
    await app.register(jwt_1.default, { secret: env_1.env.jwtSecret, sign: { algorithm: "HS256" }, verify: { algorithms: ["HS256"] } });
    await app.register(multipart_1.default, {
        limits: { fileSize: 25 * 1024 * 1024, files: 3 },
    });
    await app.register(static_1.default, {
        root: path_1.default.resolve(env_1.env.uploadDir),
        prefix: "/uploads/",
        decorateReply: false,
    });
    app.decorate("authenticate", async (request, reply) => {
        try {
            await request.jwtVerify();
        }
        catch {
            reply.code(401).send({ error: "Unauthorized" });
            return;
        }
        if (await (0, authTokens_1.accessJtiRevoked)(request.user.jti)) {
            reply.code(401).send({ error: "Unauthorized" });
            return;
        }
        const user = await prisma_1.prisma.user.findUnique({
            where: { id: request.user.userId },
            select: { sessionEpoch: true, status: true },
        });
        if (!user || user.sessionEpoch !== (request.user.epoch ?? 0)) {
            reply.code(401).send({ error: "Unauthorized" });
            return;
        }
        // Admin Dashboard v2: suspended / deleted accounts lose API access at once.
        if (user.status !== "ACTIVE") {
            reply.code(401).send({ error: "Unauthorized", code: user.status === "SUSPENDED" ? "ACCOUNT_SUSPENDED" : "ACCOUNT_CLOSED" });
        }
    });
    app.addHook("onRequest", async (request) => {
        request.log.info({ method: request.method, url: request.url, reqId: request.id }, "incoming");
    });
    app.addHook("onResponse", async (request, reply) => {
        (0, requestStats_1.countRequest)(reply.statusCode, request.url);
        request.log.info({
            method: request.method,
            url: request.url,
            status: reply.statusCode,
            ms: reply.elapsedTime,
        }, "completed");
    });
    app.get("/health", async () => ({ ok: true }));
    // QA SHA gate: deployed backend + frontend build SHAs (no secrets).
    await app.register(version_1.versionRoutes);
    await app.register(auth_1.authRoutes);
    // SSO (Google / Facebook) + email magic code. Buttons show per GET /auth/providers.
    await app.register(authSso_1.ssoRoutes);
    await app.register(resumes_1.resumeRoutes);
    await app.register(userDashboard_1.userDashboardRoutes);
    await app.register(ai_1.aiRoutes);
    await app.register(templates_1.templateRoutes);
    await app.register(jobs_1.jobRoutes);
    await app.register(export_1.exportRoutes);
    await app.register(ats_1.atsRoutes);
    await app.register(companies_1.companyRoutes);
    await app.register(locations_1.locationRoutes);
    // All admin APIs live under /admin, behind the router-level adminGuard.
    await app.register(admin_1.adminRoutes, { prefix: "/admin" });
    await app.register(coverLetters_1.coverLetterRoutes);
    await app.register(admin_1.landingTemplateRoutes);
    // Users & Activity, consent audit, page views, PDF/template control (admin routes are guarded).
    await app.register(activity_1.adminActivityRoutes, { prefix: "/admin" });
    await app.register(adminPdf_1.adminPdfRoutes, { prefix: "/admin" });
    // Admin Dashboard v2: overview charts, system health, billing, manage team (RBAC).
    await app.register(adminV2_1.adminV2Routes, { prefix: "/admin" });
    await app.register(activity_1.trackingRoutes);
    await app.register(adminPdf_1.publicTemplateSettingsRoutes);
    await app.register(contact_1.contactRoutes);
    // PDF Tools: plan limits + usage records (tools run in the browser; no PDF is uploaded).
    await app.register(pdfTools_1.pdfToolRoutes);
    await app.register(pdfTools_1.adminPdfToolRoutes, { prefix: "/admin" });
    // Public site status (Admin Settings): brand name, sign-ups open, maintenance banner. No secrets.
    app.get("/site/status", async (_request, reply) => {
        const st = await (0, appSettings_1.getAdminSettings)();
        reply.header("Cache-Control", "public, max-age=30");
        return {
            siteName: st.siteName,
            registrationOpen: st.registrationOpen,
            maintenance: st.maintenance.enabled ? { enabled: true, message: st.maintenance.message } : { enabled: false, message: "" },
        };
    });
    // Audio Noise Remover (DeepFilterNet3 worker, ffmpeg fallbacks). Temp files live
    // outside uploads/ and are deleted after 1 hour. A missing ffmpeg only disables this tool.
    const audio = new service_1.AudioService((0, config_1.loadAudioConfig)(), app.log);
    try {
        await audio.init();
    }
    catch (err) {
        app.log.warn({ err: err instanceof Error ? err.message : String(err) }, "audio tool init failed");
    }
    app.addHook("onClose", async () => audio.close());
    await app.register(audio_1.audioRoutes, { service: audio });
    (0, requestStats_1.startRequestStats)();
    app.addHook("onClose", async () => (0, requestStats_1.stopRequestStats)());
    // BUG-1625: remove PDF job folders left by a crash, restart or timeout.
    const stopSweeper = (0, pdfServer_1.startJobSweeper)(app.log);
    app.addHook("onClose", async () => stopSweeper());
    // BUG-1736: signing keys of deleted accounts (also those deleted before this fix): at startup, then daily.
    const sweepKeys = () => (0, pdfSign_1.sweepSigningKeys)(async (ids) => new Set((await prisma_1.prisma.user.findMany({ where: { id: { in: ids }, status: { not: "DELETED" } }, select: { id: true } })).map((u) => u.id)))
        .then((n) => n && app.log.info({ accounts: n }, "removed signing keys of deleted accounts"))
        .catch((err) => app.log.warn({ err: String(err).slice(0, 120) }, "signing key sweep failed"));
    void sweepKeys();
    const keyTimer = setInterval(() => void sweepKeys(), 24 * 3600_000);
    keyTimer.unref();
    app.addHook("onClose", async () => clearInterval(keyTimer));
    await app.listen({ port: env_1.env.apiPort, host: "0.0.0.0" });
    app.log.info({ port: env_1.env.apiPort, redis: (0, redis_1.redisStatus)().active, uploads: env_1.env.uploadDir }, `API listening on http://0.0.0.0:${env_1.env.apiPort}`);
}
main().catch((err) => {
    console.error(JSON.stringify({ level: "fatal", err: String(err), stack: err?.stack }));
    process.exit(1);
});
