import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { EventEmitter } from "node:events";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";
import Fastify from "fastify";

import { DEFAULT_SHUTDOWN_TIMEOUT_MS, installShutdown, shutdownTimeoutMs } from "./shutdown";

const quiet = () => undefined;
const delay = (ms: number) => new Promise((r) => setTimeout(r, ms));

test("shutdown: timeout is 25 s by default and SHUTDOWN_TIMEOUT_MS overrides it", () => {
  assert.equal(DEFAULT_SHUTDOWN_TIMEOUT_MS, 25_000);
  assert.equal(shutdownTimeoutMs(undefined), 25_000);
  assert.equal(shutdownTimeoutMs(""), 25_000);
  assert.equal(shutdownTimeoutMs("abc"), 25_000);
  assert.equal(shutdownTimeoutMs("-5"), 25_000);
  assert.equal(shutdownTimeoutMs("1500"), 1500);
});

test("shutdown: SIGTERM runs close once and exits 0; a second signal is ignored", async () => {
  const proc = new EventEmitter();
  const codes: number[] = [];
  let closes = 0;
  installShutdown({ name: "t", close: async () => { closes++; await delay(20); }, exit: (c) => codes.push(c), proc, log: quiet });
  proc.emit("SIGTERM");
  proc.emit("SIGINT");
  await delay(80);
  assert.equal(closes, 1);
  assert.deepEqual(codes, [0]);
});

test("shutdown: a drain that outlasts the timeout calls force() and exits 1", async () => {
  const codes: number[] = [];
  let forced = 0;
  const trigger = installShutdown({ name: "t", close: () => new Promise(() => undefined), force: () => forced++, timeoutMs: 60, exit: (c) => codes.push(c), proc: new EventEmitter(), log: quiet });
  assert.equal(await trigger(), 1);
  assert.equal(forced, 1);
  assert.deepEqual(codes, [1]);
});

test("shutdown: a failing close exits 1", async () => {
  const codes: number[] = [];
  const trigger = installShutdown({ name: "t", close: async () => { throw new Error("boom"); }, exit: (c) => codes.push(c), proc: new EventEmitter(), log: quiet });
  assert.equal(await trigger(), 1);
  assert.deepEqual(codes, [1]);
});

test("shutdown: Fastify drains an in-flight request, refuses new ones, then closes the resources in order", async () => {
  const app = Fastify();
  const order: string[] = [];
  app.get("/slow", async () => {
    await delay(300);
    return { ok: true };
  });
  app.addHook("onClose", async () => void order.push("app"));
  await app.listen({ host: "127.0.0.1", port: 0 });
  const addr = app.server.address() as { port: number };
  const url = "http://127.0.0.1:" + addr.port;
  const inflight = fetch(url + "/slow", { headers: { connection: "close" } }).then(async (r) => ({ status: r.status, body: await r.json() }));
  await delay(60);
  const codes: number[] = [];
  const trigger = installShutdown({
    name: "t",
    close: async () => {
      await app.close();
      order.push("browser");
      order.push("prisma");
    },
    force: () => app.server.closeAllConnections(),
    exit: (c) => codes.push(c),
    proc: new EventEmitter(),
    log: quiet,
  });
  const done = trigger();
  await delay(30);
  const refused = await fetch(url + "/slow").then(() => "answered", () => "refused");
  assert.equal(refused, "refused");
  assert.deepEqual(await inflight, { status: 200, body: { ok: true } });
  assert.equal(await done, 0);
  assert.deepEqual(order, ["app", "browser", "prisma"]);
  assert.deepEqual(codes, [0]);
});

test("shutdown: a real signal stops the renderer and office services quickly with exit 0", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rb-sig-"));
  const secret = "z".repeat(40);
  const root = path.resolve(__dirname, "../..");
  const start = (entry: string, env: Record<string, string>, port: number) =>
    spawn(process.execPath, ["--import", "tsx", path.join(root, entry)], { cwd: root, env: { PATH: process.env.PATH ?? "", LOG_LEVEL: "silent", SHUTDOWN_TIMEOUT_MS: "5000", ...env, PORT: String(port) }, stdio: ["ignore", "pipe", "pipe"] });
  try {
    const cases: Array<[string, Record<string, string>, number, string]> = [
      ["src/services/renderer/index.ts", { RENDERER_SECRET: secret, RENDERER_ALLOWED_PRINT_ORIGINS: "http://127.0.0.1:3000", RENDERER_PORT: "4793" }, 4793, "renderer"],
      ["src/services/office/index.ts", { OFFICE_SECRET: secret, OFFICE_PORT: "4794", OFFICE_WORK_DIR: path.join(dir, "w") }, 4794, "office"],
    ];
    for (const [entry, env, port, name] of cases) {
      const child = start(entry, env, port);
      let ready = false;
      for (let i = 0; i < 60 && !ready; i++) {
        await delay(250);
        ready = await fetch("http://127.0.0.1:" + port + "/healthz").then((r) => r.ok, () => false);
      }
      assert.ok(ready, name + " did not start");
      const exited = new Promise<number | null>((r) => child.once("exit", (code) => r(code)));
      const t0 = Date.now();
      child.kill("SIGTERM");
      assert.equal(await exited, 0, name);
      assert.ok(Date.now() - t0 < 4000, name + " took too long to stop");
    }
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
