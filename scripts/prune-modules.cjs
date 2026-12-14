#!/usr/bin/env node
/* eslint-disable */
// prune-modules.cjs - image slimming helper (build time only, never shipped).
//   node scripts/prune-modules.cjs <node_modules dir> --entry <file> [--entry <file>...] [--keep <pkg>...] [--bin <name>...] [--dry]
// Keeps only the packages a runtime entry can load and deletes every other package from node_modules:
//   1. walks the entry files (JS or TS): relative require()/import/import() are followed, bare specifiers are collected;
//   2. keeps those packages plus everything they list under dependencies / optionalDependencies / peerDependencies
//      (peers: only when installed and not optional), resolved with Node's own lookup (nested node_modules included);
//   3. --keep adds packages by name (with their dependencies); --bin keeps .bin/<name>, the rest of .bin is deleted;
//   4. .prisma (the generated client) is kept when @prisma/client is kept.
// Dynamic require() with a computed name is not seen: list such packages with --keep.
const fs = require("fs"), path = require("path"), { builtinModules } = require("module");
const argv = process.argv.slice(2);
const nm = path.resolve(argv.shift() || "");
const entries = [], keepNames = [], bins = []; let dry = false, cur = null;
for (const a of argv) {
  if (a === "--entry") cur = entries; else if (a === "--keep") cur = keepNames; else if (a === "--bin") cur = bins;
  else if (a === "--dry") { dry = true; cur = null; } else if (cur) cur.push(a);
}
if (!fs.existsSync(nm) || !entries.length) { console.error("usage: prune-modules.cjs <node_modules> --entry <file>... [--keep pkg...] [--bin name...] [--dry]"); process.exit(2); }
const builtin = new Set(builtinModules);
const SPEC = /(?:\brequire\(\s*|\bfrom\s+|\bimport\(\s*|\bimport\s+)["']([^"']+)["']/g;
const EXT = [".js", ".cjs", ".mjs", ".ts", ".json"];
function fileFor(base) {
  const cands = [base]; if (/\.(c|m)?js$/.test(base)) cands.push(base.replace(/\.(c|m)?js$/, ".ts"));
  for (const e of EXT) cands.push(base + e); for (const e of EXT) cands.push(path.join(base, "index" + e));
  for (const c of cands) { try { if (fs.statSync(c).isFile()) return c; } catch {} } return null;
}
const seen = new Set(), bare = new Set();
function walk(f) {
  if (seen.has(f)) return; seen.add(f);
  if (!/\.(c|m)?(j|t)s$/.test(f)) return;
  const s = fs.readFileSync(f, "utf8"); let m; SPEC.lastIndex = 0;
  while ((m = SPEC.exec(s))) {
    const sp = m[1];
    if (sp.startsWith(".") || sp.startsWith("/")) { const r = fileFor(path.resolve(path.dirname(f), sp)); if (r) walk(r); }
    else if (!sp.startsWith("node:")) {
      const n = sp.startsWith("@") ? sp.split("/").slice(0, 2).join("/") : sp.split("/")[0];
      if (!builtin.has(n) && /^(@[a-z0-9._-]+\/)?[a-z0-9._-]+$/i.test(n)) bare.add(n);
    }
  }
}
for (const e of entries) { const f = fileFor(path.resolve(e)); if (!f) { console.error("entry not found: " + e); process.exit(2); } walk(f); }
for (const k of keepNames) bare.add(k);
function findPkg(fromDir, name) {
  let d = fromDir;
  for (;;) {
    const p = path.join(d, "node_modules", name);
    if (fs.existsSync(path.join(p, "package.json"))) return p;
    const up = path.dirname(d); if (up === d || !d.startsWith(path.dirname(nm))) return null; d = up;
  }
}
const keep = new Set();
function addPkg(dir) {
  if (keep.has(dir)) return; keep.add(dir);
  let j = {}; try { j = JSON.parse(fs.readFileSync(path.join(dir, "package.json"), "utf8")); } catch {}
  const optPeer = (n) => j.peerDependenciesMeta && j.peerDependenciesMeta[n] && j.peerDependenciesMeta[n].optional;
  for (const k of ["dependencies", "optionalDependencies", "peerDependencies"])
    for (const n of Object.keys(j[k] || {})) { if (k === "peerDependencies" && optPeer(n)) continue; const q = findPkg(dir, n); if (q) addPkg(q); }
}
const missing = [];
for (const n of bare) { const p = findPkg(path.dirname(nm), n); if (p) addPkg(p); else missing.push(n); }
let removed = 0, freed = 0;
function size(p) { let t = 0; try { const st = fs.lstatSync(p); if (st.isDirectory()) for (const c of fs.readdirSync(p)) t += size(path.join(p, c)); else t = st.size; } catch {} return t; }
function rm(p) { freed += size(p); removed++; if (!dry) fs.rmSync(p, { recursive: true, force: true }); }
function sweep(dir) { // dir = a node_modules directory
  for (const ent of fs.readdirSync(dir)) {
    const p = path.join(dir, ent);
    if (ent === ".bin") { for (const b of fs.readdirSync(p)) if (!bins.includes(b)) rm(path.join(p, b)); continue; }
    if (ent === ".prisma") { if (![...keep].some(k => k.endsWith(path.join("@prisma", "client")))) rm(p); continue; }
    if (ent.startsWith(".")) { if (ent === ".package-lock.json") rm(p); continue; }
    if (ent.startsWith("@")) { for (const sub of fs.readdirSync(p)) { const sp = path.join(p, sub); if (!keep.has(sp)) rm(sp); } if (!dry && fs.existsSync(p) && !fs.readdirSync(p).length) fs.rmdirSync(p); continue; }
    if (!keep.has(p)) rm(p);
  }
  for (const k of keep) { const nested = path.join(k, "node_modules"); if (path.dirname(k) === dir || path.dirname(path.dirname(k)) === dir && path.basename(path.dirname(k)).startsWith("@")) { if (fs.existsSync(nested)) sweep(nested); } }
}
sweep(nm);
console.log("prune-modules: entries=" + entries.length + " files=" + seen.size + " kept_pkgs=" + keep.size + " removed=" + removed + " freed=" + (freed / 1048576).toFixed(1) + " MB" + (dry ? " (dry run)" : ""));
if (missing.length) console.log("prune-modules: not installed (ignored): " + missing.join(" "));
