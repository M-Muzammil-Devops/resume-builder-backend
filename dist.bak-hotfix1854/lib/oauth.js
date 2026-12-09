"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OAUTH_STATE_COOKIE = exports.GOOGLE_ISSUERS = exports.FACEBOOK_GRAPH = exports.OAUTH_PROVIDERS = void 0;
exports.isOAuthProvider = isOAuthProvider;
exports.providerConfigured = providerConfigured;
exports.redirectUri = redirectUri;
exports.randomToken = randomToken;
exports.pkceChallenge = pkceChallenge;
exports.sha256 = sha256;
exports.authorizeUrl = authorizeUrl;
exports.decodeJwtPayload = decodeJwtPayload;
exports.googleProfileFromIdToken = googleProfileFromIdToken;
exports.appSecretProof = appSecretProof;
exports.safeNextPath = safeNextPath;
exports.stateCookie = stateCookie;
exports.readCookie = readCookie;
const crypto_1 = require("crypto");
const urls_1 = require("./urls");
exports.OAUTH_PROVIDERS = ["google", "facebook"];
exports.FACEBOOK_GRAPH = "https://graph.facebook.com/v19.0";
exports.GOOGLE_ISSUERS = ["https://accounts.google.com", "accounts.google.com"];
function isOAuthProvider(value) {
    return exports.OAUTH_PROVIDERS.includes(value);
}
function providerConfigured(cfg, provider) {
    if (!cfg.redirectBase)
        return false;
    return provider === "google"
        ? Boolean(cfg.googleClientId && cfg.googleClientSecret)
        : Boolean(cfg.facebookAppId && cfg.facebookAppSecret);
}
/** The exact redirect URI to register with the provider. */
function redirectUri(cfg, provider) {
    const base = (0, urls_1.stripTrailingSlash)(cfg.redirectBase);
    const prefix = "/" + cfg.apiPublicPath.replace(/^\/+|\/+$/g, "");
    return `${base}${prefix === "/" ? "" : prefix}/auth/oauth/${provider}/callback`;
}
function randomToken(bytes = 32) {
    return (0, crypto_1.randomBytes)(bytes).toString("base64url");
}
function pkceChallenge(verifier) {
    return (0, crypto_1.createHash)("sha256").update(verifier).digest("base64url");
}
function sha256(value) {
    return (0, crypto_1.createHash)("sha256").update(value).digest("hex");
}
function authorizeUrl(cfg, provider, opts) {
    if (provider === "google") {
        const params = new URLSearchParams({
            client_id: cfg.googleClientId,
            redirect_uri: redirectUri(cfg, provider),
            response_type: "code",
            scope: "openid email profile",
            state: opts.state,
            nonce: opts.nonce,
            code_challenge: pkceChallenge(opts.verifier),
            code_challenge_method: "S256",
            prompt: "select_account",
        });
        return `https://accounts.google.com/o/oauth2/v2/auth?${params}`;
    }
    const params = new URLSearchParams({
        client_id: cfg.facebookAppId,
        redirect_uri: redirectUri(cfg, provider),
        response_type: "code",
        scope: "email,public_profile",
        state: opts.state,
    });
    return `https://www.facebook.com/v19.0/dialog/oauth?${params}`;
}
/** Decode a JWT payload without verifying the signature (the token came straight from Google over TLS). */
function decodeJwtPayload(token) {
    const part = token.split(".")[1];
    if (!part)
        return null;
    try {
        return JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    }
    catch {
        return null;
    }
}
/**
 * OIDC Core 3.1.3.7 checks for an ID token received directly from the token endpoint over TLS:
 * issuer, audience, expiry and our nonce. Returns null on any mismatch.
 */
function googleProfileFromIdToken(idToken, expect) {
    const claims = decodeJwtPayload(idToken);
    if (!claims)
        return null;
    const now = Math.floor((expect.now ?? Date.now()) / 1000);
    const aud = claims.aud;
    const audOk = Array.isArray(aud) ? aud.includes(expect.clientId) : aud === expect.clientId;
    if (!audOk)
        return null;
    if (!exports.GOOGLE_ISSUERS.includes(String(claims.iss)))
        return null;
    if (typeof claims.exp !== "number" || claims.exp < now - 60)
        return null;
    if (!expect.nonce || claims.nonce !== expect.nonce)
        return null;
    if (typeof claims.sub !== "string" || !claims.sub)
        return null;
    const email = typeof claims.email === "string" ? claims.email.trim().toLowerCase() : "";
    return {
        providerUserId: claims.sub,
        email,
        emailVerified: claims.email_verified === true || claims.email_verified === "true",
        name: typeof claims.name === "string" ? claims.name : "",
    };
}
/** Facebook's appsecret_proof for Graph calls. */
function appSecretProof(accessToken, appSecret) {
    return (0, crypto_1.createHmac)("sha256", appSecret).update(accessToken).digest("hex");
}
/** Only same-site relative paths survive as the post-login destination. */
function safeNextPath(value) {
    const raw = typeof value === "string" ? value.trim() : "";
    if (!raw || raw.length > 300)
        return "";
    if (!raw.startsWith("/") || raw.startsWith("//") || raw.startsWith("/\\"))
        return "";
    if (/[\u0000-\u001f\\]/.test(raw))
        return "";
    return raw;
}
/** Name of the short-lived cookie that binds the OAuth state to the browser that started it. */
exports.OAUTH_STATE_COOKIE = "rb_oauth_state";
function stateCookie(cfg, value, secure) {
    const prefix = "/" + cfg.apiPublicPath.replace(/^\/+|\/+$/g, "");
    const path = `${prefix === "/" ? "" : prefix}/auth/oauth`;
    const base = `${exports.OAUTH_STATE_COOKIE}=${value ? encodeURIComponent(value) : ""}; Path=${path}; HttpOnly; SameSite=Lax${secure ? "; Secure" : ""}`;
    return value ? `${base}; Max-Age=600` : `${base}; Max-Age=0`;
}
function readCookie(header, name) {
    const raw = typeof header === "string" ? header : "";
    for (const part of raw.split(";")) {
        const [k, ...rest] = part.trim().split("=");
        if (k === name) {
            try {
                return decodeURIComponent(rest.join("="));
            }
            catch {
                return "";
            }
        }
    }
    return "";
}
