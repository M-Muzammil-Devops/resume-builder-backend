import test from "node:test";
import assert from "node:assert/strict";
import Fastify from "fastify";
import { prisma } from "../prisma";
import { aiRoutes } from "../routes/ai";

type Role = "user" | "pro" | "admin";
const users: Record<string, { role: Role; plan: string }> = {
  free: { role: "user", plan: "FREE" },
  pro: { role: "user", plan: "PRO" },
  admin: { role: "admin", plan: "FREE" },
};
(prisma as any).user = { findUnique: async ({ where }: any) => users[where.id] ?? null };
(prisma as any).resume = { findFirst: async () => null };

async function app() {
  const a = Fastify();
  a.decorate("authenticate", async (req: any) => {
    req.user = { userId: String(req.headers["x-uid"]), role: users[String(req.headers["x-uid"])]?.role ?? "user" };
  });
  await a.register(aiRoutes);
  return a;
}
const ROUTES = ["/ai/jd-tailor", "/ai/improve", "/ai/rewrite", "/ai/ats-check", "/ai/cover-letter", "/ai/tailor"];

test("Free: every AI route answers 402 AI_PAID_ONLY before validation, cache or Gemini", async () => {
  const a = await app();
  for (const url of ROUTES) {
    const r = await a.inject({ method: "POST", url, headers: { "x-uid": "free" }, payload: {} });
    assert.equal(r.statusCode, 402, url);
    const b = r.json();
    assert.equal(b.code, "AI_PAID_ONLY");
    assert.equal(b.limit, 0);
    assert.equal(b.upgrade, true);
  }
  const acc = await a.inject({ method: "GET", url: "/ai/access", headers: { "x-uid": "free" } });
  assert.deepEqual(acc.json(), { tier: "free", paid: false, dailyLimit: 0 });
  await a.close();
});

test("Pro and admin pass the gate (their own validation answers) and report 30 / 100", async () => {
  const a = await app();
  for (const uid of ["pro", "admin"]) {
    for (const url of ROUTES) {
      const r = await a.inject({ method: "POST", url, headers: { "x-uid": uid }, payload: {} });
      assert.notEqual(r.statusCode, 402, `${uid} ${url}`);
    }
  }
  assert.deepEqual((await a.inject({ method: "GET", url: "/ai/access", headers: { "x-uid": "pro" } })).json(), { tier: "pro", paid: true, dailyLimit: 30 });
  assert.deepEqual((await a.inject({ method: "GET", url: "/ai/access", headers: { "x-uid": "admin" } })).json(), { tier: "admin", paid: true, dailyLimit: 100 });
  await a.close();
});
