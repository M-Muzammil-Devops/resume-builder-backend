"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const oauth_1 = require("./oauth");
const cfg = {
    googleClientId: "gid.apps.googleusercontent.com",
    googleClientSecret: "gsecret",
    facebookAppId: "",
    facebookAppSecret: "",
    redirectBase: "https://devops.elevatesofts.com/",
    apiPublicPath: "/rb-api",
};
function jwt(claims) {
    const enc = (o) => Buffer.from(JSON.stringify(o)).toString("base64url");
    return `${enc({ alg: "RS256" })}.${enc(claims)}.sig`;
}
(0, node_test_1.test)("SSO: a provider is configured only with both keys and a redirect base", () => {
    strict_1.default.equal((0, oauth_1.providerConfigured)(cfg, "google"), true);
    strict_1.default.equal((0, oauth_1.providerConfigured)(cfg, "facebook"), false);
    strict_1.default.equal((0, oauth_1.providerConfigured)({ ...cfg, redirectBase: "" }, "google"), false);
});
(0, node_test_1.test)("SSO: redirect URIs go through the public /rb-api path", () => {
    strict_1.default.equal((0, oauth_1.redirectUri)(cfg, "google"), "https://devops.elevatesofts.com/rb-api/auth/oauth/google/callback");
    strict_1.default.equal((0, oauth_1.redirectUri)(cfg, "facebook"), "https://devops.elevatesofts.com/rb-api/auth/oauth/facebook/callback");
});
(0, node_test_1.test)("SSO: Google authorize URL carries state, nonce and an S256 PKCE challenge", () => {
    const url = new URL((0, oauth_1.authorizeUrl)(cfg, "google", { state: "st", nonce: "nn", verifier: "vv" }));
    strict_1.default.equal(url.origin, "https://accounts.google.com");
    strict_1.default.equal(url.searchParams.get("state"), "st");
    strict_1.default.equal(url.searchParams.get("nonce"), "nn");
    strict_1.default.equal(url.searchParams.get("code_challenge"), (0, oauth_1.pkceChallenge)("vv"));
    strict_1.default.equal(url.searchParams.get("code_challenge_method"), "S256");
    strict_1.default.equal(url.searchParams.get("scope"), "openid email profile");
});
(0, node_test_1.test)("SSO: Google ID token claims are checked (aud, iss, exp, nonce)", () => {
    const now = Date.now();
    const good = {
        iss: "https://accounts.google.com",
        aud: cfg.googleClientId,
        exp: Math.floor(now / 1000) + 300,
        nonce: "n1",
        sub: "123",
        email: "A@B.com",
        email_verified: true,
        name: "Ann",
    };
    const profile = (0, oauth_1.googleProfileFromIdToken)(jwt(good), { clientId: cfg.googleClientId, nonce: "n1", now });
    strict_1.default.deepEqual(profile, { providerUserId: "123", email: "a@b.com", emailVerified: true, name: "Ann" });
    strict_1.default.equal((0, oauth_1.googleProfileFromIdToken)(jwt({ ...good, aud: "other" }), { clientId: cfg.googleClientId, nonce: "n1", now }), null);
    strict_1.default.equal((0, oauth_1.googleProfileFromIdToken)(jwt({ ...good, iss: "https://evil" }), { clientId: cfg.googleClientId, nonce: "n1", now }), null);
    strict_1.default.equal((0, oauth_1.googleProfileFromIdToken)(jwt({ ...good, nonce: "x" }), { clientId: cfg.googleClientId, nonce: "n1", now }), null);
    strict_1.default.equal((0, oauth_1.googleProfileFromIdToken)(jwt({ ...good, exp: 1 }), { clientId: cfg.googleClientId, nonce: "n1", now }), null);
    strict_1.default.equal((0, oauth_1.googleProfileFromIdToken)("garbage", { clientId: cfg.googleClientId, nonce: "n1", now }), null);
});
(0, node_test_1.test)("SSO: only same-site relative next paths survive", () => {
    strict_1.default.equal((0, oauth_1.safeNextPath)("/user/editor/abc?x=1"), "/user/editor/abc?x=1");
    strict_1.default.equal((0, oauth_1.safeNextPath)("//evil.com"), "");
    strict_1.default.equal((0, oauth_1.safeNextPath)("https://evil.com"), "");
    strict_1.default.equal((0, oauth_1.safeNextPath)("/\\evil.com"), "");
    strict_1.default.equal((0, oauth_1.safeNextPath)(undefined), "");
});
(0, node_test_1.test)("SSO: state cookie is HttpOnly, Lax, Secure and scoped to the OAuth routes", () => {
    const set = (0, oauth_1.stateCookie)(cfg, "abc", true);
    strict_1.default.match(set, /^rb_oauth_state=abc; Path=\/rb-api\/auth\/oauth; HttpOnly; SameSite=Lax; Secure; Max-Age=600$/);
    strict_1.default.match((0, oauth_1.stateCookie)(cfg, null, true), /Max-Age=0$/);
    strict_1.default.equal((0, oauth_1.readCookie)("a=1; rb_oauth_state=abc%3D; b=2", "rb_oauth_state"), "abc=");
});
