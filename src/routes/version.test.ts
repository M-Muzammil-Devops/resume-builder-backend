import { test } from "node:test";
import assert from "node:assert/strict";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import Fastify from "fastify";
import { versionRoutes } from "./version";

test("GET /version: backend SHA + build time, frontend best effort, no-store", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "ver-"));
  writeFileSync(path.join(d, "version.json"), JSON.stringify({ sha: "0123456789abcdef0123456789abcdef01234567", builtAt: "2026-11-30T19:00:00.000Z", dirty: false }));
  const fe = Fastify();
  fe.get("/version.json", async () => ({ sha: "89abcdef0123", builtAt: "2026-11-30T19:01:00.000Z", secret: "x" }));
  await fe.listen({ port: 0, host: "127.0.0.1" });
  const port = (fe.server.address() as { port: number }).port;
  const app = Fastify();
  await app.register(versionRoutes, { file: path.join(d, "version.json"), frontendUrl: `http://127.0.0.1:${port}/version.json` });
  const r = await app.inject({ method: "GET", url: "/version" });
  assert.equal(r.statusCode, 200);
  assert.equal(r.headers["cache-control"], "no-store");
  const j = r.json();
  assert.equal(j.be.sha, "0123456789abcdef0123456789abcdef01234567");
  assert.equal(j.be.builtAt, "2026-11-30T19:00:00.000Z");
  assert.deepEqual(j.fe, { sha: "89abcdef0123", builtAt: "2026-11-30T19:01:00.000Z" });
  assert.equal(JSON.stringify(j).includes("secret"), false);
  await app.close(); await fe.close();
});

test("GET /version: bad or missing files give 'unknown', never file contents", async () => {
  const d = mkdtempSync(path.join(tmpdir(), "ver-"));
  writeFileSync(path.join(d, "version.json"), JSON.stringify({ sha: "not a sha; DATABASE_URL=x" }));
  const app = Fastify();
  await app.register(versionRoutes, { file: path.join(d, "version.json"), frontendUrl: "http://127.0.0.1:9/version.json" });
  const j = (await app.inject({ method: "GET", url: "/version" })).json();
  assert.equal(j.be.sha, "unknown");
  assert.equal(j.fe, null);
  assert.equal(JSON.stringify(j).includes("DATABASE_URL"), false);
  await app.close();
});
