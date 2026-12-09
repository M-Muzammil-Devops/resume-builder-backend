"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_fs_1 = require("node:fs");
const node_os_1 = __importDefault(require("node:os"));
const node_path_1 = __importDefault(require("node:path"));
const node_test_1 = require("node:test");
const config_1 = require("./config");
const jobStore_1 = require("./jobStore");
const service_1 = require("./service");
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
function make() {
    const tmp = (0, node_fs_1.mkdtempSync)(node_path_1.default.join(node_os_1.default.tmpdir(), "aud27-"));
    const svc = new service_1.AudioService({ ...(0, config_1.loadAudioConfig)({}), tmpDir: tmp, ffmpegPath: "ffmpeg-missing-for-test", ffprobePath: "ffprobe-missing-for-test" }, quiet, new jobStore_1.MemoryJobStore());
    const refunds = [];
    svc.onQuotaRefund = (job) => refunds.push(job.id);
    return { svc, tmp, refunds, priv: svc };
}
let n = 0;
function put(svc, tmp, status) {
    n += 1;
    const id = `27000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    (0, node_fs_1.mkdirSync)(node_path_1.default.join(tmp, id), { recursive: true });
    const job = {
        id, userId: "owner", dir: node_path_1.default.join(tmp, id), status, progress: 40, step: "x", mode: "noise", strength: 80, output: "same",
        input: { name: "a.mp3", sizeBytes: 10, codec: "mp3", container: "mp3", duration: 60, channels: 1, sampleRate: 44100, streamIndex: 0, hasVideo: false },
        spec: { ext: "mp3", label: "MP3" }, createdAt: Date.now() - 1000, estimateMs: 1000, abort: new AbortController(),
    };
    svc.jobs.set(id, job);
    return job;
}
(0, node_test_1.test)("round27 config: AUDIO_HOURLY_LIMIT sets the quota (default 10, old name still read)", () => {
    strict_1.default.equal((0, config_1.loadAudioConfig)({}).uploadsPerHour, 10);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_HOURLY_LIMIT: "25" }).uploadsPerHour, 25);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_UPLOADS_PER_HOUR: "7" }).uploadsPerHour, 7);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_HOURLY_LIMIT: "30", AUDIO_UPLOADS_PER_HOUR: "7" }).uploadsPerHour, 30);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_HOURLY_LIMIT: "abc" }).uploadsPerHour, 10);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_HOURLY_LIMIT: "0" }).uploadsPerHour, 10);
});
(0, node_test_1.test)("round27 cancel (remove) of a queued / processing job refunds once; done / failed jobs do not", async () => {
    const { svc, tmp, refunds } = make();
    const q = put(svc, tmp, "queued");
    const p = put(svc, tmp, "denoising");
    const d = put(svc, tmp, "done");
    const f = put(svc, tmp, "failed");
    for (const j of [q, p, d, f])
        await svc.remove(j);
    strict_1.default.deepEqual(refunds, [q.id, p.id]);
    svc.close();
});
(0, node_test_1.test)("round27 stale jobs are refunded exactly once", () => {
    const { svc, tmp, refunds, priv } = make();
    const s = put(svc, tmp, "queued"); // not in the queue -> stale
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    strict_1.default.equal(s.status, "failed");
    strict_1.default.equal(svc.releaseStale("sweep"), 0);
    strict_1.default.deepEqual(refunds, [s.id]);
    strict_1.default.equal(priv.queue.length, 0);
    svc.close();
});
(0, node_test_1.test)("round27 a crash in processing is refunded; a throwing hook never breaks the pipeline", async () => {
    const { svc, tmp, refunds, priv } = make();
    const j = put(svc, tmp, "queued");
    priv.queue.push(j.id);
    svc.process = async () => {
        throw new Error("worker crashed");
    };
    await svc.pump();
    strict_1.default.equal(j.status, "failed");
    strict_1.default.deepEqual(refunds, [j.id]);
    svc.onQuotaRefund = () => {
        throw new Error("hook bug");
    };
    const k = put(svc, tmp, "queued");
    await svc.remove(k);
    strict_1.default.equal(k.status, "canceled");
    svc.close();
});
