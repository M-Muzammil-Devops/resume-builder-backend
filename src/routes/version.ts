// GET /version (public, via nginx: /rb-api/version): the deployed backend git SHA and build time, plus
// the frontend build SHA (read from the frontend's /version.json on the same host). No secrets.
import { readFileSync } from "node:fs";
import path from "node:path";
import type { FastifyInstance } from "fastify";

type Build = { sha: string; builtAt: string | null; dirty?: boolean };
const SHA = /^[0-9a-f]{7,40}$|^unknown$/;

function readBuild(file: string): Build {
  try {
    const j = JSON.parse(readFileSync(file, "utf8")) as Partial<Build>;
    return { sha: typeof j.sha === "string" && SHA.test(j.sha) ? j.sha : "unknown", builtAt: typeof j.builtAt === "string" ? j.builtAt : null, dirty: !!j.dirty };
  } catch {
    return { sha: "unknown", builtAt: null };
  }
}

const startedAt = new Date().toISOString();
type Cache = { at: number; v: Build | null };

async function frontendBuild(url: string, feCache: Cache): Promise<Build | null> {
  if (feCache.at && Date.now() - feCache.at < 30_000) return feCache.v;
  let v: Build | null = null;
  try {
    const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
    if (r.ok) {
      const j = (await r.json()) as Partial<Build>;
      v = { sha: typeof j.sha === "string" && SHA.test(j.sha) ? j.sha : "unknown", builtAt: typeof j.builtAt === "string" ? j.builtAt : null };
    }
  } catch { /* frontend down or not on this host */ }
  feCache.at = Date.now(); feCache.v = v;
  return v;
}

export async function versionRoutes(app: FastifyInstance, opts: { file?: string; frontendUrl?: string } = {}) {
  const be = readBuild(opts.file ?? path.resolve(__dirname, "..", "version.json"));
  const feUrl = opts.frontendUrl ?? process.env.FRONTEND_VERSION_URL ?? `http://127.0.0.1:${process.env.FRONTEND_PORT || "3000"}/version.json`;
  const cache: Cache = { at: 0, v: null };
  app.get("/version", async (_req, reply) => {
    reply.header("Cache-Control", "no-store");
    return { be: { ...be, startedAt }, fe: await frontendBuild(feUrl, cache) };
  });
}
