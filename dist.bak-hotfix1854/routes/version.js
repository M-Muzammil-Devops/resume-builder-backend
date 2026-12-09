"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.versionRoutes = versionRoutes;
// GET /version (public, via nginx: /rb-api/version): the deployed backend git SHA and build time, plus
// the frontend build SHA (read from the frontend's /version.json on the same host). No secrets.
const node_fs_1 = require("node:fs");
const node_path_1 = __importDefault(require("node:path"));
const SHA = /^[0-9a-f]{7,40}$|^unknown$/;
function readBuild(file) {
    try {
        const j = JSON.parse((0, node_fs_1.readFileSync)(file, "utf8"));
        return { sha: typeof j.sha === "string" && SHA.test(j.sha) ? j.sha : "unknown", builtAt: typeof j.builtAt === "string" ? j.builtAt : null, dirty: !!j.dirty };
    }
    catch {
        return { sha: "unknown", builtAt: null };
    }
}
const startedAt = new Date().toISOString();
async function frontendBuild(url, feCache) {
    if (feCache.at && Date.now() - feCache.at < 30_000)
        return feCache.v;
    let v = null;
    try {
        const r = await fetch(url, { signal: AbortSignal.timeout(1500) });
        if (r.ok) {
            const j = (await r.json());
            v = { sha: typeof j.sha === "string" && SHA.test(j.sha) ? j.sha : "unknown", builtAt: typeof j.builtAt === "string" ? j.builtAt : null };
        }
    }
    catch { /* frontend down or not on this host */ }
    feCache.at = Date.now();
    feCache.v = v;
    return v;
}
async function versionRoutes(app, opts = {}) {
    const be = readBuild(opts.file ?? node_path_1.default.resolve(__dirname, "..", "version.json"));
    const feUrl = opts.frontendUrl ?? process.env.FRONTEND_VERSION_URL ?? `http://127.0.0.1:${process.env.FRONTEND_PORT || "3000"}/version.json`;
    const cache = { at: 0, v: null };
    app.get("/version", async (_req, reply) => {
        reply.header("Cache-Control", "no-store");
        return { be: { ...be, startedAt }, fe: await frontendBuild(feUrl, cache) };
    });
}
