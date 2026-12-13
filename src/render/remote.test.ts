import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import http from "node:http";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, beforeEach, test } from "node:test";

import { PrintRenderError, exportErrorBody } from "../lib/exportFormats";
import { SERVICE_SECRET_HEADER, ServiceError, callServiceToFile, officeService, rendererService } from "../lib/serviceClient";
import { renderHtml, renderResume } from "./index";

const SECRET = "s".repeat(40);
type Seen = { url: string; secret: string | undefined; type: string | undefined; body: string };
let seen: Seen[] = [];
let answer: (req: http.IncomingMessage, res: http.ServerResponse) => void = () => undefined;
let server: http.Server;
let base = "";
const log = { info: () => undefined };
const job = { printUrl: "http://frontend:3000/print/abc", token: "t.o.k", pageSize: "A4" as const, watermark: null, marginMm: 0, publicOrigin: "https://cvotter.com" };

before(async () => {
  server = http.createServer((req, res) => {
    const parts: Buffer[] = [];
    req.on("data", (c: Buffer) => parts.push(c));
    req.on("end", () => {
      seen.push({ url: req.url || "", secret: req.headers[SERVICE_SECRET_HEADER] as string | undefined, type: req.headers["content-type"], body: Buffer.concat(parts).toString("utf8") });
      answer(req, res);
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", () => r()));
  base = "http://127.0.0.1:" + (server.address() as AddressInfo).port;
});
after(() => new Promise<void>((r) => server.close(() => r())));
beforeEach(() => {
  seen = [];
  process.env.RENDERER_URL = base + "/";
  process.env.RENDERER_SECRET = SECRET;
  delete process.env.RENDERER_TIMEOUT_MS;
});
after(() => {
  delete process.env.RENDERER_URL;
  delete process.env.RENDERER_SECRET;
});

const pdfAnswer = (_req: http.IncomingMessage, res: http.ServerResponse) => {
  res.writeHead(200, { "content-type": "application/pdf" });
  res.end("%PDF-1.7\nfake");
};

test("remote: no RENDERER_URL / OFFICE_URL = local (today's behaviour)", () => {
  const keep = process.env.RENDERER_URL;
  delete process.env.RENDERER_URL;
  delete process.env.OFFICE_URL;
  assert.equal(rendererService(), null);
  assert.equal(officeService(), null);
  process.env.RENDERER_URL = keep;
});

test("remote: resume job goes to /v1/render/resume with the secret header and JSON body", async () => {
  answer = pdfAnswer;
  const pdf = await renderResume(job, log);
  assert.equal(Buffer.from(pdf).toString("latin1"), "%PDF-1.7\nfake");
  assert.equal(seen.length, 1);
  assert.equal(seen[0].url, "/v1/render/resume");
  assert.equal(seen[0].secret, SECRET);
  assert.equal(seen[0].type, "application/json");
  assert.deepEqual(JSON.parse(seen[0].body), job);
});

test("remote: letter html goes to /v1/render/html", async () => {
  answer = pdfAnswer;
  await renderHtml("<p>Hi</p>", "US Letter");
  assert.equal(seen[0].url, "/v1/render/html");
  assert.deepEqual(JSON.parse(seen[0].body), { html: "<p>Hi</p>", pageSize: "US Letter" });
});

test("remote: PRINT_RENDER keeps the message and page log (same public error as local)", async () => {
  answer = (_req, res) => {
    res.writeHead(422, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "PRINT_RENDER", message: "The print view did not finish loading in time.", pageLog: ["[error] x"] }));
  };
  const err = await renderResume(job, log).then(() => null, (e) => e);
  assert.ok(err instanceof PrintRenderError);
  assert.deepEqual(err.pageLog, ["[error] x"]);
  assert.equal(exportErrorBody(err).message, "The print view did not finish loading in time.");
});

test("remote: busy / unknown errors give the generic retry message", async () => {
  answer = (_req, res) => {
    res.writeHead(503, { "content-type": "application/json" });
    res.end(JSON.stringify({ code: "RENDERER_BUSY", message: "busy" }));
  };
  const err = await renderResume(job, log).then(() => null, (e) => e);
  assert.equal(exportErrorBody(err).message, "The PDF could not be created. Please try again.");
});

test("remote: a non-PDF answer is refused", async () => {
  answer = (_req, res) => {
    res.writeHead(200, { "content-type": "application/pdf" });
    res.end("<html>");
  };
  await assert.rejects(renderResume(job, log), /NOT_PDF/);
});

test("remote: missing/short secret fails closed without calling the service", async () => {
  process.env.RENDERER_SECRET = "short";
  answer = pdfAnswer;
  const err = await renderResume(job, log).then(() => null, (e) => e);
  assert.equal(seen.length, 0);
  assert.match(exportErrorBody(err).message, /renderer is not available/);
});

test("remote: unreachable service = renderer not available (no local fallback)", async () => {
  process.env.RENDERER_URL = "http://127.0.0.1:1";
  const err = await renderResume(job, log).then(() => null, (e) => e);
  assert.match(exportErrorBody(err).message, /renderer is not available/);
});

test("client: timeout and size cap; a failed download leaves no file", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rb-client-"));
  try {
    answer = (_req, res) => {
      res.writeHead(200);
      res.end(Buffer.alloc(2048));
    };
    const svc = { url: base, secret: SECRET, timeoutMs: 5000 };
    const file = path.join(dir, "a.pdf");
    const err = await callServiceToFile({ service: svc, path: "/x", body: "1", contentType: "application/octet-stream", maxBytes: 1000 }, file).then(() => null, (e) => e);
    assert.ok(err instanceof ServiceError);
    assert.equal(err.code, "RESPONSE_TOO_LARGE");
    assert.ok(!existsSync(file));
    assert.equal(await callServiceToFile({ service: svc, path: "/x", body: "1", contentType: "application/octet-stream", maxBytes: 4096 }, file), 2048);

    answer = () => undefined; // never answers
    const slow = await callServiceToFile({ service: { ...svc, timeoutMs: 300 }, path: "/x", body: "1", contentType: "application/octet-stream", maxBytes: 10 }, path.join(dir, "b.pdf")).then(() => null, (e) => e);
    assert.equal(slow?.code, "SERVICE_TIMEOUT");
  } finally {
    await fs.rm(dir, { recursive: true, force: true });
  }
});
