"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const fastify_1 = __importDefault(require("fastify"));
const contact_1 = require("./contact");
async function build(sent, opts = {}) {
    const app = (0, fastify_1.default)();
    await app.register(contact_1.contactRoutes, {
        send: async (m) => {
            if (opts.fail)
                throw new Error("smtp down");
            sent.push(m);
            return { delivered: true };
        },
        configured: () => opts.configured ?? true,
        to: () => "owner@example.com",
    });
    return app;
}
const good = { name: "Ayesha Khan", email: "ayesha@example.com", message: "Hello, I have a question about PDF export." };
(0, node_test_1.test)("checkContact validates name, email and message", () => {
    strict_1.default.equal((0, contact_1.checkContact)(good).ok, true);
    strict_1.default.deepEqual((0, contact_1.checkContact)({ ...good, name: " " }), { ok: false, field: "name", message: "Please enter your name." });
    strict_1.default.equal((0, contact_1.checkContact)({ ...good, email: "nope" }).field, "email");
    strict_1.default.equal((0, contact_1.checkContact)({ ...good, message: "short" }).field, "message");
    strict_1.default.equal((0, contact_1.checkContact)(null).ok, false);
    const r = (0, contact_1.checkContact)({ ...good, name: "Eve\r\nBcc: x@y.z" });
    strict_1.default.ok(r.ok && !/[\r\n]/.test(r.value.name), "CR/LF stripped from single-line fields");
});
(0, node_test_1.test)("honeypot and client IP helpers", () => {
    strict_1.default.equal((0, contact_1.isBot)({ ...good, website: "http://spam" }), true);
    strict_1.default.equal((0, contact_1.isBot)({ ...good, website: "" }), false);
    strict_1.default.equal((0, contact_1.contactClientIp)({ ip: "127.0.0.1", headers: { "x-real-ip": "203.0.113.9" } }), "203.0.113.9");
    // X-Real-IP from a non-loopback peer is ignored (cannot be spoofed past nginx).
    strict_1.default.equal((0, contact_1.contactClientIp)({ ip: "198.51.100.1", headers: { "x-real-ip": "203.0.113.9" } }), "198.51.100.1");
});
(0, node_test_1.test)("POST /contact emails ADMIN_EMAIL and escapes HTML", async () => {
    const sent = [];
    const app = await build(sent);
    const res = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.0.0.1" }, payload: { ...good, message: "<script>alert(1)</script> please help" } });
    strict_1.default.equal(res.statusCode, 202);
    strict_1.default.equal(sent.length, 1);
    strict_1.default.equal(sent[0].to, "owner@example.com");
    strict_1.default.match(sent[0].text, /ayesha@example.com/);
    strict_1.default.ok(!sent[0].html.includes("<script>"));
    await app.close();
});
(0, node_test_1.test)("POST /contact: honeypot sends nothing, bad input is 400, SMTP off is 503, SMTP error is 502", async () => {
    const sent = [];
    const app = await build(sent);
    const bot = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.0.0.2" }, payload: { ...good, website: "x" } });
    strict_1.default.equal(bot.statusCode, 202);
    strict_1.default.equal(sent.length, 0);
    const bad = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.0.0.2" }, payload: { ...good, email: "bad" } });
    strict_1.default.equal(bad.statusCode, 400);
    strict_1.default.equal(bad.json().field, "email");
    await app.close();
    const off = await build(sent, { configured: false });
    strict_1.default.equal((await off.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.0.0.3" }, payload: good })).statusCode, 503);
    await off.close();
    const down = await build(sent, { fail: true });
    strict_1.default.equal((await down.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.0.0.4" }, payload: good })).statusCode, 502);
    await down.close();
});
(0, node_test_1.test)(`POST /contact is limited to ${contact_1.CONTACT_LIMIT_PER_HOUR} per hour per IP`, async () => {
    const sent = [];
    const app = await build(sent);
    for (let i = 0; i < contact_1.CONTACT_LIMIT_PER_HOUR; i++) {
        const r = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.9.9.9" }, payload: { ...good, email: `ip${i}@example.com` } });
        strict_1.default.equal(r.statusCode, 202);
    }
    const blocked = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.9.9.9" }, payload: { ...good, email: "ip9@example.com" } });
    strict_1.default.equal(blocked.statusCode, 429);
    const other = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.9.9.10" }, payload: { ...good, email: "fresh@example.com" } });
    strict_1.default.equal(other.statusCode, 202);
    await app.close();
});
(0, node_test_1.test)(`POST /contact is limited to ${contact_1.CONTACT_EMAIL_LIMIT_PER_HOUR} per hour per sender email, even from rotating IPs`, async () => {
    const sent = [];
    const app = await build(sent);
    const payload = { ...good, email: "Rotating@Example.com" };
    for (let i = 0; i < contact_1.CONTACT_EMAIL_LIMIT_PER_HOUR; i++) {
        const r = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": `10.7.0.${i + 1}` }, payload });
        strict_1.default.equal(r.statusCode, 202);
    }
    const blocked = await app.inject({ method: "POST", url: "/contact", headers: { "x-real-ip": "10.7.0.99" }, payload: { ...payload, email: "rotating@example.com" } });
    strict_1.default.equal(blocked.statusCode, 429);
    strict_1.default.equal(sent.length, contact_1.CONTACT_EMAIL_LIMIT_PER_HOUR);
    await app.close();
});
(0, node_test_1.test)("contact IP: a remote peer cannot pick its IP with X-Real-IP; trustProxy resolves nginx's X-Forwarded-For", async () => {
    const app = (0, fastify_1.default)({ trustProxy: "127.0.0.1,::1" });
    app.get("/ip", async (request) => ({ ip: (0, contact_1.contactClientIp)(request) }));
    const viaNginx = await app.inject({ method: "GET", url: "/ip", remoteAddress: "127.0.0.1", headers: { "x-forwarded-for": "203.0.113.7" } });
    strict_1.default.equal(viaNginx.json().ip, "203.0.113.7");
    const spoof = await app.inject({ method: "GET", url: "/ip", remoteAddress: "198.51.100.4", headers: { "x-forwarded-for": "1.2.3.4", "x-real-ip": "1.2.3.4" } });
    strict_1.default.equal(spoof.json().ip, "198.51.100.4");
    await app.close();
});
