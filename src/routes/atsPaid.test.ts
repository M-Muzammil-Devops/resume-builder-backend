import test from "node:test";
import assert from "node:assert/strict";
import Fastify, { type FastifyReply, type FastifyRequest } from "fastify";
import jwt from "@fastify/jwt";
import { atsRoutes, type AtsRouteOptions } from "./ats";
import { DEVOPS_JD, STRONG_RESUME } from "../ats/advanced.fixture";

const db = { resume: { findFirst: async ({ where }: { where: { id: string } }) => (where.id === "r1" ? { id: "r1", content: STRONG_RESUME } : null) } } as unknown as NonNullable<AtsRouteOptions["db"]>;

async function build(tier: "free" | "pro") {
  let kw = 0;
  let rw = 0;
  const app = Fastify();
  await app.register(jwt, { secret: "test-secret-test-secret-test-secret" });
  app.decorate("authenticate", async (request: FastifyRequest, reply: FastifyReply) => {
    try { await request.jwtVerify(); } catch { reply.code(401).send({ error: "Unauthorized" }); }
  });
  await app.register(atsRoutes, {
    db,
    ai: { keywords: async () => { kw++; return ["kubernetes"]; }, rewrite: async () => { rw++; return "Led a team that cut deploy time by 40%."; } },
    aiTier: async () => tier,
  });
  const h = { authorization: `Bearer ${app.jwt.sign({ userId: "u1", email: "a@b.c", role: "user" })}` };
  return { app, h, calls: () => ({ kw, rw }) };
}

test("Free: ATS analyze and rewrite never call Gemini (rule-based result still returned)", async () => {
  const { app, h, calls } = await build("free");
  const a = await app.inject({ method: "POST", url: "/ats/analyze", headers: h, payload: { resumeId: "r1", jobDescription: DEVOPS_JD } });
  assert.equal(a.statusCode, 200);
  assert.ok(typeof a.json().result.score === "number");
  const r = await app.inject({ method: "POST", url: "/ats/rewrite", headers: h, payload: { resumeId: "r1", section: "experience", text: "Worked on deployments and was responsible for servers." } });
  assert.equal(r.statusCode, 200);
  assert.deepEqual(calls(), { kw: 0, rw: 0 });
  await app.close();
});

test("Pro: ATS analyze uses the AI keyword extraction", async () => {
  const { app, h, calls } = await build("pro");
  const a = await app.inject({ method: "POST", url: "/ats/analyze", headers: h, payload: { resumeId: "r1", jobDescription: DEVOPS_JD + " (pro run)" } });
  assert.equal(a.statusCode, 200);
  assert.equal(calls().kw, 1);
  await app.close();
});
