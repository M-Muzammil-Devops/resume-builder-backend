import assert from "node:assert/strict";
import http from "node:http";
import type { AddressInfo } from "node:net";
import { after, before, test } from "node:test";

import { resolveChromeExecutable } from "../../lib/chrome";
import { PDFDocument } from "pdf-lib";
import { renderResume } from "../../render";
import { launchBrowser } from "../../render/browser";
import { BusyError, SERVICE_SECRET_HEADER, jobLane, secretOk } from "../common";
import { buildRendererApp, printUrlOk, type RendererConfig } from "./app";

const SECRET = "r".repeat(48);
const hasChrome = Boolean(resolveChromeExecutable());
let launches = 0;
let page: http.Server;
let origin = "";
let svc: Awaited<ReturnType<typeof buildRendererApp>>;

const PRINT_OK = '<!doctype html><html><body><div class="resume-page" data-print-ready style="font-family:Lato"><a href="ORIGIN/r/abc">me</a> Hello</div></body></html>';
const PRINT_ERR = '<!doctype html><html><body><div data-print-error="Not found"></div></body></html>';

before(async () => {
  page = http.createServer((req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end(req.url === "/print/bad" ? PRINT_ERR : PRINT_OK.replace("ORIGIN", origin));
  });
  await new Promise<void>((r) => page.listen(0, "127.0.0.1", () => r()));
  origin = "http://127.0.0.1:" + (page.address() as AddressInfo).port;
  const cfg: RendererConfig = {
    secret: SECRET,
    concurrency: 2,
    maxQueue: 4,
    maxWaitMs: 30_000,
    jobTimeoutMs: 60_000,
    allowedPrintOrigins: [origin],
    recycleAfter: 100,
    bodyLimitBytes: 1024 * 1024,
    logLevel: "silent",
    launch: async () => {
      launches++;
      return launchBrowser();
    },
  };
  svc = await buildRendererApp(cfg);
});
after(async () => {
  await svc.close();
  await new Promise<void>((r) => page.close(() => r()));
});

const auth = { [SERVICE_SECRET_HEADER]: SECRET };
const job = (id: string) => ({ printUrl: origin + "/print/" + id, token: "jwt", pageSize: "A4", watermark: null, marginMm: 0, publicOrigin: "https://cvotter.com" });

test("renderer: secret compare", () => {
  assert.ok(secretOk(SECRET, SECRET));
  assert.ok(!secretOk("x" + SECRET.slice(1), SECRET));
  assert.ok(!secretOk(undefined, SECRET));
  assert.ok(!secretOk("short", "short")); // a weak secret never authenticates
});

test("renderer: /v1 needs the secret, /healthz does not", async () => {
  const none = await svc.app.inject({ method: "POST", url: "/v1/render/html", payload: { html: "<p>x</p>", pageSize: "A4" } });
  assert.equal(none.statusCode, 401);
  const wrong = await svc.app.inject({ method: "POST", url: "/v1/render/html", headers: { [SERVICE_SECRET_HEADER]: "w".repeat(48) }, payload: { html: "<p>x</p>", pageSize: "A4" } });
  assert.equal(wrong.statusCode, 401);
  const health = await svc.app.inject({ method: "GET", url: "/healthz" });
  assert.equal(health.statusCode, 200);
  assert.equal(health.json().ok, true);
});

test("renderer: print URL allow-list (no SSRF)", () => {
  const allowed = ["http://frontend:3000"];
  assert.ok(printUrlOk("http://frontend:3000/print/abc123", allowed));
  assert.ok(!printUrlOk("http://evil:3000/print/abc", allowed));
  assert.ok(!printUrlOk("http://frontend:3000/admin", allowed));
  assert.ok(!printUrlOk("http://frontend:3000/print/a/b", allowed));
  assert.ok(!printUrlOk("http://frontend:3000/print/a?x=1", allowed));
  assert.ok(!printUrlOk("http://u:p@frontend:3000/print/a", allowed));
  assert.ok(!printUrlOk("file:///etc/passwd", allowed));
});

test("renderer: bad jobs are refused before Chrome starts", async () => {
  const before = launches;
  const other = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: { ...job("x"), printUrl: "http://169.254.169.254/print/x" } });
  assert.equal(other.statusCode, 400);
  assert.equal(other.json().code, "BAD_PRINT_URL");
  const extra = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: { ...job("x"), extra: 1 } });
  assert.equal(extra.statusCode, 400);
  const margin = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: { ...job("x"), marginMm: 500 } });
  assert.equal(margin.statusCode, 400);
  const pub = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: { ...job("x"), publicOrigin: "javascript:alert(1)" } });
  assert.equal(pub.statusCode, 400);
  assert.equal(launches, before);
});

test("renderer: lane runs at most 2 at once, queues, then says busy", async () => {
  const lane = jobLane(2, 1, 5_000);
  let running = 0;
  let peak = 0;
  const gate: Array<() => void> = [];
  const job = () =>
    lane.run(async () => {
      running++;
      peak = Math.max(peak, running);
      await new Promise<void>((r) => gate.push(r));
      running--;
    });
  const a = job();
  const b = job();
  const c = job(); // waits
  await new Promise((r) => setTimeout(r, 20));
  await assert.rejects(job(), BusyError); // queue full
  assert.equal(lane.active, 2);
  assert.equal(lane.waiting, 1);
  gate.shift()?.();
  await new Promise((r) => setTimeout(r, 20));
  gate.splice(0).forEach((g) => g());
  await new Promise((r) => setTimeout(r, 20));
  gate.splice(0).forEach((g) => g());
  await Promise.all([a, b, c]);
  assert.equal(peak, 2);
  const slow = jobLane(1, 1, 50);
  const hold = slow.run(() => new Promise((r) => setTimeout(r, 200)));
  await assert.rejects(slow.run(async () => 1), BusyError); // waited too long
  await hold;
});

test("renderer: real Chrome: letter HTML, resume print view and print error; one shared browser", { skip: !hasChrome }, async () => {
  const [h1, h2, r1] = await Promise.all([
    svc.app.inject({ method: "POST", url: "/v1/render/html", headers: auth, payload: { html: "<p>Letter one</p>", pageSize: "A4" } }),
    svc.app.inject({ method: "POST", url: "/v1/render/html", headers: auth, payload: { html: "<p>Letter two</p>", pageSize: "US Letter" } }),
    svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: { ...job("abc"), watermark: "Made with CVotter", marginMm: 10 } }),
  ]);
  for (const r of [h1, h2, r1]) {
    assert.equal(r.statusCode, 200, r.body.slice(0, 200));
    assert.equal(r.headers["content-type"], "application/pdf");
    assert.equal(r.rawPayload.subarray(0, 5).toString("latin1"), "%PDF-");
  }
  // The internal origin never reaches the PDF (link rewritten to the public site).
  assert.ok(!r1.rawPayload.toString("latin1").includes(origin));
  const bad = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: job("bad") });
  assert.equal(bad.statusCode, 422);
  assert.equal(bad.json().code, "PRINT_RENDER");
  assert.match(bad.json().message, /could not load the resume: Not found/);
  assert.equal(launches, 1);
});

test("renderer: same page count and paper size as the local path (parity)", { skip: !hasChrome }, async () => {
  delete process.env.RENDERER_URL;
  for (const pageSize of ["A4", "US Letter"] as const) {
    const j = { ...job("abc"), pageSize, watermark: "Made with CVotter", marginMm: 8 };
    const local = await PDFDocument.load(await renderResume(j, { info: () => undefined }));
    const remote = await svc.app.inject({ method: "POST", url: "/v1/render/resume", headers: auth, payload: j });
    const doc = await PDFDocument.load(remote.rawPayload);
    assert.equal(doc.getPageCount(), local.getPageCount());
    assert.deepEqual(doc.getPage(0).getSize(), local.getPage(0).getSize());
  }
});
