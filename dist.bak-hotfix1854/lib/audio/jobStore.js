"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.MemoryJobStore = exports.RedisJobStore = exports.JOB_TTL_SECONDS = exports.JOB_KEY_PREFIX = void 0;
exports.toStored = toStored;
const redis_1 = require("../redis");
exports.JOB_KEY_PREFIX = "audio:job:v1:";
/** Job state lives 1 hour after its last update (matches the 1-hour file retention). */
exports.JOB_TTL_SECONDS = 3600;
function toStored(job) {
    // eslint-disable-next-line @typescript-eslint/no-unused-vars
    const { abort, ...rest } = job;
    return rest;
}
/** Redis-backed store (uses the app's shared client; a no-op when REDIS_ENABLED=false or Redis is down). */
class RedisJobStore {
    ttlSeconds;
    constructor(ttlSeconds = exports.JOB_TTL_SECONDS) {
        this.ttlSeconds = ttlSeconds;
    }
    get persistent() {
        return (0, redis_1.isRedisActive)();
    }
    async save(job) {
        await (0, redis_1.cacheSet)(exports.JOB_KEY_PREFIX + job.id, job, this.ttlSeconds);
    }
    async remove(id) {
        await (0, redis_1.cacheDel)(exports.JOB_KEY_PREFIX + id);
    }
    async loadAll() {
        const keys = await (0, redis_1.cacheKeys)(exports.JOB_KEY_PREFIX);
        const jobs = [];
        for (const k of keys) {
            const j = await (0, redis_1.cacheGet)(k);
            if (j && typeof j.id === "string" && typeof j.userId === "string" && typeof j.dir === "string")
                jobs.push(j);
        }
        return jobs;
    }
}
exports.RedisJobStore = RedisJobStore;
/** In-memory store: used in tests (shared between two AudioService instances to simulate a restart). */
class MemoryJobStore {
    persistent = true;
    data = new Map();
    async save(job) {
        this.data.set(job.id, JSON.stringify(job));
    }
    async remove(id) {
        this.data.delete(id);
    }
    async loadAll() {
        return [...this.data.values()].map((v) => JSON.parse(v));
    }
}
exports.MemoryJobStore = MemoryJobStore;
