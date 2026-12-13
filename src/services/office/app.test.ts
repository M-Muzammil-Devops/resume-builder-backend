import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import type { AddressInfo } from "node:net";
import os from "node:os";
import path from "node:path";
import { after, before, test } from "node:test";

import { PdfServerError, newJobDir, officeToPdf, pdfServerCfg, serverToolsReady } from "../../lib/pdfServer";
import { SERVICE_SECRET_HEADER } from "../common";
import { buildOfficeApp, type OfficeConfig } from "./app";
import { sweepOfficeJobs } from "./convert";

const SECRET = "o".repeat(40);
const root = path.join(os.tmpdir(), "rb-office-test-" + process.pid);
const FAKE = [
  "#!/bin/sh",
  "# Fake soffice for tests: behaves by the input text.",
  'OUT=""; IN=""; prev=""',
  'for a in "$@"; do if [ "$prev" = "--outdir" ]; then OUT="$a"; fi; prev="$a"; IN="$a"; done',
  'if grep -q SLEEP "$IN"; then sleep 20; fi',
  'if grep -q PASSWORD "$IN"; then echo "Error: source file could not be loaded (password)" >&2; exit 1; fi',
  'if grep -q NOTPDF "$IN"; then echo junk > "$OUT/input.pdf"; exit 0; fi',
  'printf "%%PDF-1.4\\n%%fake\\n" > "$OUT/input.pdf"',
  "",
].join("\n");

let fake = "";
let svc: Awaited<ReturnType<typeof buildOfficeApp>>;
let workDir = "";
const cfgOf = (over: Partial<OfficeConfig>): OfficeConfig => ({
  secret: SECRET,
  soffice: fake,
  workDir,
  timeoutMs: 1500,
  maxInputBytes: 1024 * 1024,
  maxOutputBytes: 10 * 1024 * 1024,
  prlimit: "",
  cpuSeconds: 60,
  concurrency: 1,
  maxQueue: 2,
  maxWaitMs: 10_000,
  sweepAgeMs: 60_000,
  logLevel: "silent",
  ...over,
});

before(async () => {
  await fs.mkdir(root, { recursive: true });
  fake = path.join(root, "fake-soffice.sh");
  await fs.writeFile(fake, FAKE, { mode: 0o755 });
  workDir = path.join(root, "work");
  svc = await buildOfficeApp(cfgOf({}));
});
after(async () => {
  await svc.close();
  await fs.rm(root, { recursive: true, force: true });
});

const post = (body: Buffer | string, ext: string, secret = SECRET) =>
  svc.app.inject({ method: "POST", url: "/v1/convert", headers: { [SERVICE_SECRET_HEADER]: secret, "content-type": "application/octet-stream", "x-file-ext": ext }, payload: Buffer.from(body) });

async function jobsLeft() {
  return (await fs.readdir(workDir).catch(() => [] as string[])).filter((n) => n.startsWith("oj-")).length;
}

test("office: secret required; healthz open", async () => {
  assert.equal((await post("hello", "txt", "w".repeat(40))).statusCode, 401);
  assert.equal((await svc.app.inject({ method: "GET", url: "/healthz" })).statusCode, 200);
});

test("office: converts and cleans up the job folder", async () => {
  const r = await post("hello world", "txt");
  assert.equal(r.statusCode, 200, r.body);
  assert.equal(r.headers["content-type"], "application/pdf");
  assert.equal(r.rawPayload.subarray(0, 5).toString("latin1"), "%PDF-");
  await new Promise((res) => setTimeout(res, 50));
  assert.equal(await jobsLeft(), 0);
});

test("office: refuses wrong type, fake magic, empty file, json body", async () => {
  assert.equal((await post("x", "exe")).json().code, "UNSUPPORTED_FORMAT");
  assert.equal((await post("not a zip", "docx")).json().code, "UNSUPPORTED_FORMAT");
  assert.equal((await post("", "txt")).statusCode, 422);
  const json = await svc.app.inject({ method: "POST", url: "/v1/convert", headers: { [SERVICE_SECRET_HEADER]: SECRET, "x-file-ext": "txt" }, payload: { a: 1 } });
  assert.equal(json.statusCode, 415);
  assert.equal(await jobsLeft(), 0);
});

test("office: password, not-a-PDF output and timeout give the API's codes", async () => {
  assert.equal((await post("PASSWORD", "txt")).json().code, "ENCRYPTED");
  assert.equal((await post("NOTPDF", "txt")).json().code, "CONVERT_FAILED");
  const t0 = Date.now();
  const slow = await post("SLEEP", "txt");
  assert.equal(slow.json().code, "CONVERT_TIMEOUT");
  assert.ok(Date.now() - t0 < 10_000, "the process group is killed at the timeout");
  assert.equal(await jobsLeft(), 0);
});

test("office: input size cap", async () => {
  const r = await post(Buffer.alloc(1024 * 1024 + 10, 0x41), "txt");
  assert.equal(r.statusCode, 413);
  assert.equal(r.json().code, "TOO_LARGE");
});

test("office: sweeper removes only old runner folders", async () => {
  await fs.mkdir(path.join(workDir, "oj-old"), { recursive: true });
  await fs.mkdir(path.join(workDir, "keep-me"), { recursive: true });
  assert.equal(await sweepOfficeJobs(workDir, 60_000, Date.now() + 120_000), 1);
  assert.ok(existsSync(path.join(workDir, "keep-me")));
});

test("office: API officeToPdf uses OFFICE_URL (same errors), local when unset", async () => {
  await svc.app.listen({ host: "127.0.0.1", port: 0 });
  const url = "http://127.0.0.1:" + (svc.app.server.address() as AddressInfo).port;
  pdfServerCfg.workDir = path.join(root, "api-work");
  process.env.OFFICE_URL = url;
  process.env.OFFICE_SECRET = SECRET;
  try {
    assert.equal(serverToolsReady().office, true);
    const dir = await newJobDir();
    await fs.writeFile(path.join(dir, "input.txt"), "hello");
    const out = await officeToPdf(dir, path.join(dir, "input.txt"));
    assert.equal(out, path.join(dir, "out", "input.pdf"));
    assert.equal((await fs.readFile(out)).subarray(0, 5).toString("latin1"), "%PDF-");

    const dir2 = await newJobDir();
    await fs.writeFile(path.join(dir2, "input.txt"), "PASSWORD");
    const enc = await officeToPdf(dir2, path.join(dir2, "input.txt")).then(() => null, (e) => e);
    assert.ok(enc instanceof PdfServerError);
    assert.equal(enc.code, "ENCRYPTED");
    assert.equal(enc.status, 422);

    process.env.OFFICE_URL = "http://127.0.0.1:1";
    const dir3 = await newJobDir();
    await fs.writeFile(path.join(dir3, "input.txt"), "hello");
    const down = await officeToPdf(dir3, path.join(dir3, "input.txt")).then(() => null, (e) => e);
    assert.equal(down?.code, "CONVERTER_UNAVAILABLE");
    assert.equal(down?.status, 503);
  } finally {
    delete process.env.OFFICE_URL;
    delete process.env.OFFICE_SECRET;
  }
});

test("office: real LibreOffice converts a text file (prlimit on)", { skip: !existsSync("/usr/bin/soffice") }, async () => {
  const real = await buildOfficeApp(cfgOf({ soffice: "/usr/bin/soffice", prlimit: "/usr/bin/prlimit", timeoutMs: 90_000, workDir: path.join(root, "real") }));
  try {
    const r = await real.app.inject({ method: "POST", url: "/v1/convert", headers: { [SERVICE_SECRET_HEADER]: SECRET, "content-type": "application/octet-stream", "x-file-ext": "txt" }, payload: Buffer.from("CVotter office runner test\n") });
    assert.equal(r.statusCode, 200, r.body.slice(0, 300));
    assert.equal(r.rawPayload.subarray(0, 5).toString("latin1"), "%PDF-");
  } finally {
    await real.close();
  }
});
