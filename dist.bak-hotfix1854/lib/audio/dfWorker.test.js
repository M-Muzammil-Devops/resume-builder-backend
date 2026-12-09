"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_path_1 = __importDefault(require("node:path"));
const node_test_1 = require("node:test");
const dfWorker_1 = require("./dfWorker");
const FAKE = node_path_1.default.join(__dirname, "testdata", "fakeWorker.cjs");
const logs = [];
const log = { info: () => undefined, warn: (_o, m) => void logs.push(m || "") };
(0, node_test_1.test)("round23 chunked denoise: progress per chunk, inactivity timeout restarts on every chunk", async () => {
    const w = new dfWorker_1.DeepFilterWorker(process.execPath, FAKE, "cuda", log, []);
    try {
        const seen = [];
        // 4 chunks, 150 ms apart = 600 ms total, but the 400 ms limit only applies BETWEEN chunks.
        const r = await w.denoise("j1", "4:150", "out.wav", null, 400, undefined, (done, total) => seen.push(`${done}/${total}`));
        strict_1.default.equal(r.ok, true);
        strict_1.default.equal(r.chunks, 4);
        strict_1.default.deepEqual(seen, ["1/4", "2/4", "3/4", "4/4"]);
        strict_1.default.equal(w.device, "cpu");
        // The worker's CPU fallback warning reaches the API log.
        strict_1.default.ok(logs.some((m) => /falling back to CPU/.test(m)));
    }
    finally {
        w.stop();
    }
});
(0, node_test_1.test)("round23 chunked denoise: a stalled chunk still times out", async () => {
    const w = new dfWorker_1.DeepFilterWorker(process.execPath, FAKE, "cpu", log, []);
    try {
        const r = await w.denoise("j2", "2:500", "out.wav", null, 200);
        strict_1.default.deepEqual(r, { ok: false, error: "timeout" });
    }
    finally {
        w.stop();
    }
});
(0, node_test_1.test)("round23 chunk size ~60 s with a short crossfade overlap", () => {
    strict_1.default.equal(dfWorker_1.CHUNK_SECONDS, 60);
    strict_1.default.ok(dfWorker_1.OVERLAP_SECONDS > 0 && dfWorker_1.OVERLAP_SECONDS <= 1);
});
(0, node_test_1.test)("idle worker stops after idleMs, restarts lazily on the next job", async () => {
    const w = new dfWorker_1.DeepFilterWorker(process.execPath, FAKE, "cpu", log, [], 300);
    try {
        strict_1.default.equal(w.status(), "idle");
        const r1 = await w.denoise("i1", "1:10", "out.wav", null, 2000);
        strict_1.default.equal(r1.ok, true);
        strict_1.default.equal(w.status(), "ready");
        await new Promise((r) => setTimeout(r, 700));
        strict_1.default.equal(w.status(), "idle"); // stopped, memory freed
        const r2 = await w.denoise("i2", "1:10", "out.wav", null, 2000);
        strict_1.default.equal(r2.ok, true); // lazy restart
    }
    finally {
        w.stop();
    }
});
