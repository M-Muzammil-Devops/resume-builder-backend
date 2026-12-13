import assert from "node:assert/strict";
import { readFileSync, readdirSync, statSync } from "node:fs";
import path from "node:path";
import { test } from "node:test";

import { exportErrorBody } from "../lib/exportFormats";
import { resolveChromeExecutable } from "../lib/chrome";
import { launchBrowser } from "./browser";

test("browser: no Chrome found = the public 'renderer is not available' message", async () => {
  const err = await launchBrowser(() => undefined).then(() => null, (e) => e);
  assert.ok(err instanceof Error);
  assert.match(err.message, /CHROME_PATH|PUPPETEER_EXECUTABLE_PATH/);
  assert.match(exportErrorBody(err).message, /renderer is not available/);
});

test("browser: CHROME_PATH / PUPPETEER_EXECUTABLE_PATH win when the file exists", () => {
  const keep = { c: process.env.CHROME_PATH, p: process.env.PUPPETEER_EXECUTABLE_PATH };
  try {
    delete process.env.CHROME_PATH;
    process.env.PUPPETEER_EXECUTABLE_PATH = process.execPath; // any file that exists
    assert.equal(resolveChromeExecutable(), process.execPath);
    delete process.env.PUPPETEER_EXECUTABLE_PATH;
    process.env.CHROME_PATH = process.execPath;
    assert.equal(resolveChromeExecutable(), process.execPath);
  } finally {
    for (const [k, v] of [["CHROME_PATH", keep.c], ["PUPPETEER_EXECUTABLE_PATH", keep.p]] as const) {
      if (v === undefined) delete process.env[k];
      else process.env[k] = v;
    }
  }
});

test("browser: the API depends on puppeteer-core only (no bundled Chrome download) and imports nothing else", () => {
  const pkg = JSON.parse(readFileSync(path.resolve(__dirname, "../../package.json"), "utf8")) as { dependencies: Record<string, string> };
  assert.ok(pkg.dependencies["puppeteer-core"]);
  assert.equal(pkg.dependencies["puppeteer"], undefined);
  const bad: string[] = [];
  const walk = (dir: string) => {
    for (const name of readdirSync(dir)) {
      const full = path.join(dir, name);
      if (statSync(full).isDirectory()) walk(full);
      else if (/\.ts$/.test(name) && !name.endsWith("browser.test.ts") && /(from\s+|import\()["']puppeteer["']/.test(readFileSync(full, "utf8"))) bad.push(full);
    }
  };
  walk(path.resolve(__dirname, ".."));
  assert.deepEqual(bad, []);
});
