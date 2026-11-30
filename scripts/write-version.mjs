// Writes dist/version.json after `tsc` (QA SHA gate). Only the git SHA and the build time; no secrets.
import { execFileSync } from "node:child_process";
import { mkdirSync, writeFileSync } from "node:fs";
let sha = process.env.GIT_SHA || "";
if (!/^[0-9a-f]{7,40}$/.test(sha)) {
  try { sha = execFileSync("git", ["rev-parse", "HEAD"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim(); } catch { sha = "unknown"; }
}
let dirty = false;
try { dirty = execFileSync("git", ["status", "--porcelain", "--untracked-files=no"], { encoding: "utf8", stdio: ["ignore", "pipe", "ignore"] }).trim() !== ""; } catch { /* no git */ }
mkdirSync("dist", { recursive: true });
writeFileSync("dist/version.json", JSON.stringify({ sha, builtAt: new Date().toISOString(), dirty }) + "\n");
console.log(`version.json: ${sha.slice(0, 12)}${dirty ? " (dirty)" : ""}`);
