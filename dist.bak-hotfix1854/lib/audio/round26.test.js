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
const MIN = 60_000;
function make() {
    const tmp = (0, node_fs_1.mkdtempSync)(node_path_1.default.join(node_os_1.default.tmpdir(), "aud26-"));
    const svc = new service_1.AudioService({ ...(0, config_1.loadAudioConfig)({}), tmpDir: tmp, ffmpegPath: "ffmpeg-missing-for-test", ffprobePath: "ffprobe-missing-for-test" }, quiet, new jobStore_1.MemoryJobStore());
    return { svc, tmp, priv: svc };
}
let n = 0;
function put(svc, tmp, status, extra = {}) {
    n += 1;
    const id = `26000000-0000-4000-8000-${String(n).padStart(12, "0")}`;
    (0, node_fs_1.mkdirSync)(node_path_1.default.join(tmp, id), { recursive: true });
    const job = {
        id,
        userId: "owner",
        dir: node_path_1.default.join(tmp, id),
        status,
        progress: 40,
        step: "x",
        mode: "noise",
        strength: 80,
        output: "same",
        input: { name: "sharafat-voice-karachi.mp4", sizeBytes: 10, codec: "aac", container: "mov", duration: 942, channels: 1, sampleRate: 44100, streamIndex: 0, hasVideo: true },
        spec: { ext: "mp3", label: "MP3" },
        createdAt: Date.now() - 1000,
        estimateMs: 1000,
        abort: new AbortController(),
        ...extra,
    };
    svc.jobs.set(id, job);
    return job;
}
(0, node_test_1.test)("round26 max job time: 30 min default, AUDIO_MAX_JOB_MINUTES overrides", () => {
    strict_1.default.equal((0, config_1.loadAudioConfig)({}).maxJobMs, 30 * MIN);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_MAX_JOB_MINUTES: "45" }).maxJobMs, 45 * MIN);
});
(0, node_test_1.test)("round26 terminal states never hold the active slot", () => {
    const { svc, tmp } = make();
    for (const st of ["done", "failed", "canceled"])
        put(svc, tmp, st);
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    svc.close();
});
(0, node_test_1.test)("round26 a genuinely queued / running job is active; orphans and over-time jobs are stale and released", () => {
    const { svc, tmp, priv } = make();
    // queued and really in the queue → active
    const q = put(svc, tmp, "queued");
    priv.queue.push(q.id);
    strict_1.default.equal(svc.activeJobFor("owner")?.id, q.id);
    // queued but waiting longer than 2 x max → stale
    q.createdAt = Date.now() - 61 * MIN;
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    strict_1.default.equal(q.status, "failed");
    strict_1.default.equal(q.error?.code, "JOB_STALE");
    strict_1.default.equal(priv.queue.includes(q.id), false);
    // "queued" but nobody will ever run it (not in the queue) → stale
    const lost = put(svc, tmp, "queued");
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    strict_1.default.equal(lost.status, "failed");
    // processing but not the job the queue is running (left over from a crash) → stale
    const orphan = put(svc, tmp, "denoising", { startedAt: Date.now() - MIN });
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    strict_1.default.equal(orphan.status, "failed");
    // the running job → active; past 30 min → stale, aborted
    const run = put(svc, tmp, "denoising", { startedAt: Date.now() - 5 * MIN });
    priv.running = run.id;
    strict_1.default.equal(svc.activeJobFor("owner")?.id, run.id);
    run.startedAt = Date.now() - 31 * MIN;
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    strict_1.default.equal(run.abort.signal.aborted, true);
    strict_1.default.equal(run.status, "failed");
    strict_1.default.equal(svc.publicJob(run).error?.code, "JOB_STALE");
    priv.running = null;
    svc.close();
});
(0, node_test_1.test)("round26 409 names the active job (id, status, progress, file name)", async () => {
    const { svc, tmp, priv } = make();
    priv.ffmpegOk = true;
    priv.ffprobeOk = true;
    const q = put(svc, tmp, "queued");
    priv.queue.push(q.id);
    await strict_1.default.rejects(svc.assertCanAccept("owner"), (e) => {
        strict_1.default.ok(e instanceof service_1.AudioError);
        strict_1.default.equal(e.status, 409);
        strict_1.default.equal(e.code, "JOB_IN_PROGRESS");
        strict_1.default.match(e.message, /earlier file is still processing/);
        strict_1.default.equal(e.details?.activeJobId, q.id);
        strict_1.default.equal(e.details?.activeStatus, "queued");
        strict_1.default.equal(e.details?.activeName, "sharafat-voice-karachi.mp4");
        return true;
    });
    strict_1.default.equal(svc.activeJobFor("someone-else"), undefined);
    svc.close();
});
(0, node_test_1.test)("round26 a crash in processing ends in 'failed' and frees the slot", async () => {
    const { svc, tmp } = make();
    const { id, dir } = svc.newJobDir();
    (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    const job = svc.enqueue({ id, dir, userId: "owner", name: "a.mp3", sizeBytes: 1, info: put(svc, tmp, "done").input, mode: "noise", strength: 80, output: "same" });
    for (let i = 0; i < 50 && job.status !== "failed"; i++)
        await new Promise((r) => setTimeout(r, 20));
    strict_1.default.equal(job.status, "failed");
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    svc.close();
});
(0, node_test_1.test)("round26 startup: restored jobs that are not really queued are released", async () => {
    const tmp = (0, node_fs_1.mkdtempSync)(node_path_1.default.join(node_os_1.default.tmpdir(), "aud26r-"));
    const store = new jobStore_1.MemoryJobStore();
    const id = "26aaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa";
    (0, node_fs_1.mkdirSync)(node_path_1.default.join(tmp, id), { recursive: true }); // queued, but its upload is gone
    await store.save({
        id, userId: "owner", dir: node_path_1.default.join(tmp, id), status: "queued", progress: 2, step: "x", mode: "noise", strength: 80, output: "same",
        input: { name: "x.mp3", sizeBytes: 1, codec: "mp3", container: "mp3", duration: 5, channels: 1, sampleRate: 44100, streamIndex: 0, hasVideo: false },
        spec: { ext: "mp3", label: "MP3" }, createdAt: Date.now() - 1000, estimateMs: 1000,
    });
    const svc = new service_1.AudioService({ ...(0, config_1.loadAudioConfig)({}), tmpDir: tmp, ffmpegPath: "ffmpeg-missing-for-test", ffprobePath: "ffprobe-missing-for-test" }, quiet, store);
    await svc.restore(); // the queued job comes back (its folder exists) but its upload is gone
    const j = svc.jobs.get(id);
    // restore() only resumes queued jobs whose input exists, so this one is not in the queue:
    strict_1.default.equal(svc.releaseStale("startup"), j && j.status !== "failed" ? 1 : 0);
    strict_1.default.equal(svc.activeJobFor("owner"), undefined);
    svc.close();
});
(0, node_test_1.test)("round26 capabilities list the conversation mode", () => {
    const { svc } = make();
    strict_1.default.deepEqual(svc.capabilities().modes, ["noise", "conversation"]);
    svc.close();
});
