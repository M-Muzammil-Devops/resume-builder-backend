"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * SSO against the real database with a mocked Google token endpoint:
 * start -> callback (state + cookie + nonce + PKCE) -> one-time handoff -> session,
 * linking by verified email, and the pre-registration takeover guard.
 * Run: npm run test:db   (uses DATABASE_URL; creates and deletes throwaway users)
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
process.env.GOOGLE_CLIENT_ID = "test-client.apps.googleusercontent.com";
process.env.GOOGLE_CLIENT_SECRET = "test-secret";
process.env.OAUTH_REDIRECT_BASE = "https://rb.example";
process.env.APP_URL = "https://rb.example";
function idToken(claims) {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${enc({ alg: "RS256" })}.${enc(claims)}.sig`;
}
(0, node_test_1.default)("SSO: Google sign-in creates, then links, and hands off a normal session", { skip: !process.env.DATABASE_URL }, async () => {
    const Fastify = (await Promise.resolve().then(() => __importStar(require("fastify")))).default;
    const jwt = (await Promise.resolve().then(() => __importStar(require("@fastify/jwt")))).default;
    const { prisma } = await Promise.resolve().then(() => __importStar(require("../prisma")));
    const { ssoRoutes } = await Promise.resolve().then(() => __importStar(require("../routes/authSso")));
    const app = Fastify();
    await app.register(jwt, { secret: "test-secret-test-secret-test-secret-123" });
    await app.register(ssoRoutes);
    const email = `rb-sso-${Date.now()}@example.invalid`;
    const sub = `sub-${Date.now()}`;
    const realFetch = globalThis.fetch;
    let lastBody = "";
    let nonce = "";
    globalThis.fetch = (async (url, init) => {
        if (String(url).startsWith("https://oauth2.googleapis.com/token")) {
            lastBody = String(init?.body ?? "");
            const claims = { iss: "https://accounts.google.com", aud: process.env.GOOGLE_CLIENT_ID, exp: Math.floor(Date.now() / 1000) + 300, nonce, sub, email, email_verified: true, name: "Sso User" };
            return new Response(JSON.stringify({ id_token: idToken(claims), access_token: "x" }), { status: 200, headers: { "content-type": "application/json" } });
        }
        return realFetch(url, init);
    });
    async function signIn() {
        const start = await app.inject({ method: "GET", url: "/auth/oauth/google/start?intent=login" });
        strict_1.default.equal(start.statusCode, 302);
        const loc = new URL(String(start.headers.location));
        const state = loc.searchParams.get("state");
        nonce = loc.searchParams.get("nonce");
        const cookie = String(start.headers["set-cookie"]).split(";")[0];
        // Without the browser cookie the state is refused (login CSRF).
        const cb = await app.inject({ method: "GET", url: `/auth/oauth/google/callback?code=c0de&state=${state}`, headers: { cookie } });
        strict_1.default.equal(cb.statusCode, 302);
        const target = String(cb.headers.location);
        strict_1.default.match(target, /^https:\/\/rb\.example\/auth\/callback#code=/);
        strict_1.default.match(lastBody, /code_verifier=/);
        const handoff = new URLSearchParams(target.split("#")[1]).get("code");
        const ex = await app.inject({ method: "POST", url: "/auth/oauth/exchange", payload: { code: handoff } });
        strict_1.default.equal(ex.statusCode, 200);
        const again = await app.inject({ method: "POST", url: "/auth/oauth/exchange", payload: { code: handoff } });
        strict_1.default.equal(again.statusCode, 400, "handoff code is single use");
        return ex.json();
    }
    try {
        // Replay of a state without its cookie fails.
        const start = await app.inject({ method: "GET", url: "/auth/oauth/google/start" });
        const state = new URL(String(start.headers.location)).searchParams.get("state");
        const noCookie = await app.inject({ method: "GET", url: `/auth/oauth/google/callback?code=c&state=${state}` });
        strict_1.default.match(String(noCookie.headers.location), /oauth_error=expired/);
        // Pre-registered, unverified account with someone else's password: claimed, password replaced.
        const squatter = await prisma.user.create({ data: { email, passwordHash: "squatter-hash", role: "user" } });
        const first = await signIn();
        strict_1.default.equal(first.user.id, squatter.id);
        const after = await prisma.user.findUnique({ where: { id: squatter.id } });
        strict_1.default.ok(after?.emailVerifiedAt);
        strict_1.default.notEqual(after?.passwordHash, "squatter-hash");
        const link = await prisma.oAuthAccount.findFirst({ where: { provider: "google", providerUserId: sub } });
        strict_1.default.equal(link?.userId, squatter.id);
        // Second sign-in uses the stored link.
        const second = await signIn();
        strict_1.default.equal(second.user.id, squatter.id);
        strict_1.default.equal(await prisma.oAuthAccount.count({ where: { userId: squatter.id } }), 1);
    }
    finally {
        globalThis.fetch = realFetch;
        await prisma.user.deleteMany({ where: { email } });
        await app.close();
        await prisma.$disconnect();
    }
});
