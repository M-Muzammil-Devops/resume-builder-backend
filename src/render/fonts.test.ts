import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import fs from "node:fs/promises";
import os from "node:os";
import path from "node:path";
import { test } from "node:test";

import { fontBase64, fontsDir } from "./fonts";

const FAMILIES = ["Arimo", "Bitter", "Chivo", "Exo2", "Gelasio", "Lato", "Montserrat", "Oswald", "Raleway", "Rubik", "Tinos", "Volkhov"];

test("fonts: FONTS_DIR wins; only plain file names are read", async () => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), "rb-fonts-"));
  const keep = process.env.FONTS_DIR;
  try {
    await fs.writeFile(path.join(dir, "Lato-Regular.ttf"), "abc");
    process.env.FONTS_DIR = dir;
    assert.equal(fontsDir(), dir);
    assert.equal(fontBase64("Lato-Regular.ttf"), Buffer.from("abc").toString("base64"));
    assert.equal(fontBase64("Missing.ttf"), null);
    assert.equal(fontBase64("../Lato-Regular.ttf"), null);
    assert.equal(fontBase64("/etc/hostname"), null);
  } finally {
    if (keep === undefined) delete process.env.FONTS_DIR;
    else process.env.FONTS_DIR = keep;
    await fs.rm(dir, { recursive: true, force: true });
  }
});

test("fonts: default is the frontend checkout next to the backend", () => {
  const keep = process.env.FONTS_DIR;
  delete process.env.FONTS_DIR;
  try {
    assert.equal(fontsDir(), path.resolve(process.cwd(), "../resume-builder-frontend/public/fonts"));
  } finally {
    if (keep !== undefined) process.env.FONTS_DIR = keep;
  }
});

const defaultDir = path.resolve(process.cwd(), "../resume-builder-frontend/public/fonts");
test("fonts: every print family has its Regular and Bold file in the default folder", { skip: !existsSync(defaultDir) }, () => {
  for (const f of FAMILIES) {
    for (const w of ["Regular", "Bold"]) assert.ok(existsSync(path.join(defaultDir, f + "-" + w + ".ttf")), f + "-" + w + ".ttf");
  }
});
