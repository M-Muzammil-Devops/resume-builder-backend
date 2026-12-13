"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.isRedisActive = isRedisActive;
exports.initRedis = initRedis;
exports.cacheGet = cacheGet;
exports.cacheSet = cacheSet;
exports.cacheDel = cacheDel;
exports.cacheDelPrefix = cacheDelPrefix;
exports.cacheKeys = cacheKeys;
exports.cacheIncr = cacheIncr;
exports.cacheTake = cacheTake;
exports.__setRedisClientForTests = __setRedisClientForTests;
exports.redisStatus = redisStatus;
exports.redisPing = redisPing;
const env_1 = require("../config/env");
let client = null;
let disabledReason = "REDIS_ENABLED=false";
function isRedisActive() {
    return Boolean(client);
}
async function initRedis(log) {
    if (!env_1.env.redisEnabled) {
        disabledReason = "REDIS_ENABLED=false — running without cache";
        log?.info({ redis: false }, disabledReason);
        return null;
    }
    try {
        const Redis = (await Promise.resolve().then(() => __importStar(require("ioredis")))).default;
        const redis = new Redis(env_1.env.redisUrl, {
            maxRetriesPerRequest: 1,
            enableReadyCheck: true,
            lazyConnect: true,
            connectTimeout: 3000,
        });
        await redis.connect();
        client = redis;
        log?.info({ redis: true, url: env_1.env.redisUrl.replace(/\/\/.*@/, "//***@") }, "Redis connected");
        return client;
    }
    catch (err) {
        client = null;
        disabledReason = err instanceof Error ? err.message : "Redis connect failed";
        log?.warn({ err: disabledReason }, "Redis unavailable — continuing without cache");
        return null;
    }
}
async function cacheGet(key) {
    if (!client)
        return null;
    try {
        const raw = await client.get(key);
        if (!raw)
            return null;
        return JSON.parse(raw);
    }
    catch {
        return null;
    }
}
async function cacheSet(key, value, ttl = env_1.env.redisTtlSeconds) {
    if (!client)
        return;
    try {
        await client.set(key, JSON.stringify(value), "EX", ttl);
    }
    catch {
        /* ignore cache write errors */
    }
}
async function cacheDel(...keys) {
    if (!client || keys.length === 0)
        return;
    try {
        await client.del(...keys);
    }
    catch {
        /* ignore */
    }
}
/** Delete every key that starts with `prefix` (SCAN based, never KEYS). */
async function cacheDelPrefix(prefix) {
    if (!client?.scan)
        return;
    try {
        let cursor = "0";
        do {
            const [next, keys] = await client.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
            cursor = next;
            if (keys.length)
                await client.del(...keys);
        } while (cursor !== "0");
    }
    catch {
        /* ignore */
    }
}
/** Every key that starts with `prefix` (SCAN based, never KEYS). Empty when Redis is off. */
async function cacheKeys(prefix, max = 5000) {
    if (!client?.scan)
        return [];
    const out = [];
    try {
        let cursor = "0";
        do {
            const [next, keys] = await client.scan(cursor, "MATCH", `${prefix}*`, "COUNT", 200);
            cursor = next;
            out.push(...keys);
        } while (cursor !== "0" && out.length < max);
    }
    catch {
        /* ignore */
    }
    return [...new Set(out)];
}
/** Atomic counter with a TTL set on first use. null when Redis is off or fails (caller falls back). */
async function cacheIncr(key, ttl) {
    if (!client?.incr)
        return null;
    try {
        const value = await client.incr(key);
        if (value === 1 && client.expire)
            await client.expire(key, ttl);
        return value;
    }
    catch {
        return null;
    }
}
/** Read a JSON value and delete it in one step (GETDEL; GET + DEL on old servers). One-time tokens. */
async function cacheTake(key) {
    if (!client)
        return null;
    try {
        let raw;
        if (client.getdel) {
            raw = await client.getdel(key);
        }
        else {
            raw = await client.get(key);
            if (raw)
                await client.del(key);
        }
        return raw ? JSON.parse(raw) : null;
    }
    catch {
        return null;
    }
}
/** Test hook: inject a fake client. */
function __setRedisClientForTests(fake) {
    client = fake;
}
function redisStatus() {
    return { enabled: env_1.env.redisEnabled, active: isRedisActive(), reason: client ? "ok" : disabledReason };
}
/** Round-trip time of a Redis PING in ms, or null when Redis is off / not answering. */
async function redisPing(timeoutMs = 1500) {
    if (!client?.ping)
        return null;
    const started = Date.now();
    try {
        await Promise.race([
            client.ping(),
            new Promise((_, reject) => setTimeout(() => reject(new Error("timeout")), timeoutMs)),
        ]);
        return Date.now() - started;
    }
    catch {
        return null;
    }
}
