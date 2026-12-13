"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const fastify_1 = __importDefault(require("fastify"));
const admin_1 = require("../routes/admin");
/**
 * Every route in the admin router must sit under /admin and be rejected before its
 * handler runs when the caller is not authenticated (router-level adminGuard).
 */
(0, node_test_1.test)("all admin routes are under /admin and blocked without a session", async () => {
    const app = (0, fastify_1.default)();
    const routes = [];
    app.addHook("onRoute", (route) => {
        const methods = Array.isArray(route.method) ? route.method : [route.method];
        for (const method of methods) {
            if (method !== "HEAD")
                routes.push({ method, url: route.url });
        }
    });
    app.decorate("authenticate", async (_request, reply) => {
        reply.code(401).send({ error: "Unauthorized" });
    });
    await app.register(admin_1.adminRoutes, { prefix: "/admin" });
    await app.ready();
    strict_1.default.ok(routes.length >= 7, `expected admin routes, got ${routes.length}`);
    for (const route of routes) {
        strict_1.default.match(route.url, /^\/admin\//, `${route.method} ${route.url} is outside /admin`);
        const res = await app.inject({ method: route.method, url: route.url.replace(/:(\w+)/g, "x") });
        strict_1.default.equal(res.statusCode, 401, `${route.method} ${route.url} reachable without auth`);
    }
    await app.close();
});
