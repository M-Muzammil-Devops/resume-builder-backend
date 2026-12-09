"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ephSet = ephSet;
exports.ephGet = ephGet;
exports.ephTake = ephTake;
exports.ephDel = ephDel;
exports.ephIncr = ephIncr;
exports.__clearEphemeralForTests = __clearEphemeralForTests;
const redis_1 = require("./redis");
const memory = new Map();
function memGet(key) {
    const row = memory.get(key);
    if (!row)
        return null;
    if (row.expiresAt < Date.now()) {
        memory.delete(key);
        return null;
    }
    return row.value;
}
function sweep() {
    if (memory.size < 5000)
        return;
    const now = Date.now();
    for (const [key, row] of memory)
        if (row.expiresAt < now)
            memory.delete(key);
}
async function ephSet(key, value, ttlSeconds) {
    if ((0, redis_1.isRedisActive)())
        return (0, redis_1.cacheSet)(key, value, ttlSeconds);
    sweep();
    memory.set(key, { value: JSON.stringify(value), expiresAt: Date.now() + ttlSeconds * 1000 });
}
async function ephGet(key) {
    if ((0, redis_1.isRedisActive)())
        return (0, redis_1.cacheGet)(key);
    const raw = memGet(key);
    return raw ? JSON.parse(raw) : null;
}
/** Read once: the value is gone after this call (replay-proof). */
async function ephTake(key) {
    if ((0, redis_1.isRedisActive)())
        return (0, redis_1.cacheTake)(key);
    const raw = memGet(key);
    memory.delete(key);
    return raw ? JSON.parse(raw) : null;
}
async function ephDel(...keys) {
    if ((0, redis_1.isRedisActive)())
        return (0, redis_1.cacheDel)(...keys);
    for (const key of keys)
        memory.delete(key);
}
/** Atomic counter; the window starts at the first hit. */
async function ephIncr(key, ttlSeconds) {
    if ((0, redis_1.isRedisActive)()) {
        const value = await (0, redis_1.cacheIncr)(key, ttlSeconds);
        if (value !== null)
            return value;
    }
    const current = Number(memGet(key) || 0) + 1;
    const prev = memory.get(key);
    memory.set(key, {
        value: String(current),
        expiresAt: prev && prev.expiresAt > Date.now() ? prev.expiresAt : Date.now() + ttlSeconds * 1000,
    });
    return current;
}
/** Test hook. */
function __clearEphemeralForTests() {
    memory.clear();
}
