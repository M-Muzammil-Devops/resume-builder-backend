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
const redis_1 = require("../redis");
const config_1 = require("./config");
const jobStore_1 = require("./jobStore");
const media_1 = require("./media");
const service_1 = require("./service");
const quiet = { info: () => undefined, warn: () => undefined, error: () => undefined };
(0, node_test_1.test)("round23 limits: 100 MB and 20 min by default, both from env", () => {
    const def = (0, config_1.loadAudioConfig)({});
    strict_1.default.equal(config_1.DEFAULT_MAX_MB, 100);
    strict_1.default.equal(config_1.DEFAULT_MAX_SECONDS, 1200);
    strict_1.default.equal(def.maxBytes, 100 * 1024 * 1024);
    strict_1.default.equal(def.maxSeconds, 1200);
    const custom = (0, config_1.loadAudioConfig)({ AUDIO_MAX_MB: "25", AUDIO_MAX_SECONDS: "300" });
    strict_1.default.equal(custom.maxBytes, 25 * 1024 * 1024);
    strict_1.default.equal(custom.maxSeconds, 300);
    strict_1.default.equal((0, config_1.loadAudioConfig)({ AUDIO_MAX_MB: "abc" }).maxBytes, 100 * 1024 * 1024);
    strict_1.default.equal((0, media_1.tooLongMessage)(21 * 60 + 5, 1200), "This recording is 21:05 long. The limit is 20 minutes.");
});
(0, node_test_1.test)("round23 AUDIO_DEVICE: cpu by default, cuda/auto only when asked", () => {
    strict_1.default.equal((0, config_1.loadAudioConfig)({}).device, "cpu");
    strict_1.default.equal((0, config_1.normalizeDevice)(undefined), "cpu");
    strict_1.default.equal((0, config_1.normalizeDevice)(" CUDA "), "cuda");
    strict_1.default.equal((0, config_1.normalizeDevice)("auto"), "auto");
    strict_1.default.equal((0, config_1.normalizeDevice)("gpu"), "cpu");
});
(0, node_test_1.test)("round23 progress bands and empty strength", () => {
    strict_1.default.equal((0, media_1.bandProgress)(0, 20, 15, 82), 15);
    strict_1.default.equal((0, media_1.bandProgress)(10, 20, 15, 82), 48.5);
    strict_1.default.equal((0, media_1.bandProgress)(20, 20, 15, 82), 82);
    strict_1.default.equal((0, media_1.bandProgress)(30, 20, 15, 82), 82);
    strict_1.default.equal((0, media_1.bandProgress)(1, 0, 15, 82), 15);
    strict_1.default.equal((0, media_1.parseStrength)(""), 80);
    strict_1.default.equal((0, media_1.parseStrength)("   "), 80);
    strict_1.default.equal((0, media_1.parseStrength)("1e2"), null);
});
function fakeRedis() {
    const store = new Map();
    const ttls = new Map();
    return {
        store,
        ttls,
        client: {
            get: async (k) => store.get(k) ?? null,
            set: async (k, v, _mode, ttl) => {
                store.set(k, v);
                ttls.set(k, ttl ?? -1);
            },
            del: async (...ks) => void ks.forEach((k) => store.delete(k)),
            quit: async () => undefined,
            scan: async (_c, _m, pattern) => ["0", [...store.keys()].filter((k) => k.startsWith(pattern.replace(/\*$/, "")))],
        },
    };
}
function stored(dir, id, status, extra = {}) {
    return {
        id,
        userId: "u1",
        dir: node_path_1.default.join(dir, id),
        status,
        progress: 40,
        step: "x",
        mode: "noise",
        strength: 80,
        output: "same",
        input: { name: "talk.mp3", sizeBytes: 10, codec: "mp3", container: "mp3", duration: 1140, channels: 1, sampleRate: 44100, streamIndex: 0, hasVideo: false },
        spec: { ext: "mp3", label: "MP3" },
        createdAt: Date.now() - 1000,
        estimateMs: 1000,
        ...extra,
    };
}
(0, node_test_1.test)("round23 Redis job store: key prefix, 1 h TTL, load back", async () => {
    const r = fakeRedis();
    (0, redis_1.__setRedisClientForTests)(r.client);
    try {
        const s = new jobStore_1.RedisJobStore();
        strict_1.default.equal(s.persistent, true);
        const job = stored("/tmp/x", "11111111-1111-4111-8111-111111111111", "denoising");
        await s.save(job);
        const key = jobStore_1.JOB_KEY_PREFIX + job.id;
        strict_1.default.equal(r.ttls.get(key), jobStore_1.JOB_TTL_SECONDS);
        strict_1.default.equal(jobStore_1.JOB_TTL_SECONDS, 3600);
        strict_1.default.equal((await s.loadAll())[0].status, "denoising");
        await s.remove(job.id);
        strict_1.default.equal(r.store.size, 0);
    }
    finally {
        (0, redis_1.__setRedisClientForTests)(null);
    }
    strict_1.default.equal(new jobStore_1.RedisJobStore().persistent, false);
    strict_1.default.deepEqual(await new jobStore_1.RedisJobStore().loadAll(), []);
});
(0, node_test_1.test)("round23 restart: done jobs come back, running → failed 'please retry', queued → resumed", async () => {
    const tmp = (0, node_fs_1.mkdtempSync)(node_path_1.default.join(node_os_1.default.tmpdir(), "aud-"));
    const store = new jobStore_1.MemoryJobStore();
    const ids = {
        done: "aaaaaaaa-aaaa-4aaa-8aaa-aaaaaaaaaaaa",
        running: "bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb",
        queued: "cccccccc-cccc-4ccc-8ccc-cccccccccccc",
        gone: "dddddddd-dddd-4ddd-8ddd-dddddddddddd",
        outside: "eeeeeeee-eeee-4eee-8eee-eeeeeeeeeeee",
    };
    for (const id of Object.values(ids))
        (0, node_fs_1.mkdirSync)(node_path_1.default.join(tmp, id), { recursive: true });
    (0, node_fs_1.writeFileSync)(node_path_1.default.join(tmp, ids.done, "out.mp3"), "x");
    (0, node_fs_1.writeFileSync)(node_path_1.default.join(tmp, ids.running, "dec.wav"), "x");
    (0, node_fs_1.writeFileSync)(node_path_1.default.join(tmp, ids.queued, "input"), "x");
    await store.save(stored(tmp, ids.done, "done", { progress: 100, finishedAt: Date.now() }));
    await store.save(stored(tmp, ids.running, "denoising", { chunks: { done: 7, total: 19 } }));
    await store.save(stored(tmp, ids.queued, "queued", { userId: "u2" }));
    await store.save(stored(tmp, ids.gone, "done")); // result file missing → dropped
    await store.save({ ...stored(tmp, ids.outside, "done"), dir: "/etc/somewhere" }); // never trusted
    const cfg = { ...(0, config_1.loadAudioConfig)({}), tmpDir: tmp };
    const svc = new service_1.AudioService(cfg, quiet, store);
    const counts = await svc.restore();
    strict_1.default.deepEqual(counts, { restored: 3, resumed: 1, failed: 1 });
    const done = svc.jobs.get(ids.done);
    strict_1.default.equal(done.status, "done");
    strict_1.default.equal(svc.publicJob(done).progress, 100);
    const running = svc.jobs.get(ids.running);
    strict_1.default.equal(running.status, "failed");
    strict_1.default.deepEqual(running.error, { code: "SERVER_RESTARTED", message: media_1.RESTART_MESSAGE });
    strict_1.default.match(media_1.RESTART_MESSAGE, /upload it again to retry/);
    strict_1.default.equal((0, node_fs_1.existsSync)(node_path_1.default.join(tmp, ids.running)), false);
    strict_1.default.equal(JSON.parse(store.data.get(ids.running)).status, "failed"); // saved back
    const queued = svc.jobs.get(ids.queued);
    strict_1.default.equal(queued.status, "queued");
    strict_1.default.equal(svc.position(queued), 1);
    strict_1.default.ok(svc.activeJobFor("u2"));
    strict_1.default.equal(svc.jobs.has(ids.gone), false);
    strict_1.default.equal(svc.jobs.has(ids.outside), false);
    svc.close();
});
(0, node_test_1.test)("round23 job state is saved on enqueue and removed on delete", async () => {
    const tmp = (0, node_fs_1.mkdtempSync)(node_path_1.default.join(node_os_1.default.tmpdir(), "aud-"));
    const store = new jobStore_1.MemoryJobStore();
    const svc = new service_1.AudioService({ ...(0, config_1.loadAudioConfig)({}), tmpDir: tmp, ffmpegPath: "ffmpeg-missing-for-test" }, quiet, store);
    const { id, dir } = svc.newJobDir();
    (0, node_fs_1.mkdirSync)(dir, { recursive: true });
    const job = svc.enqueue({
        id,
        dir,
        userId: "u1",
        name: "a.mp3",
        sizeBytes: 1,
        info: stored(tmp, id, "queued").input,
        mode: "noise",
        strength: 80,
        output: "same",
    });
    await new Promise((r) => setTimeout(r, 50));
    strict_1.default.ok(store.data.has(job.id));
    await svc.remove(job);
    strict_1.default.equal(store.data.has(job.id), false);
    svc.close();
});
