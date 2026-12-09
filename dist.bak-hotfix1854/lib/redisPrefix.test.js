"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const redis_1 = require("./redis");
function fakeRedis(store) {
    return {
        get: async (k) => store.get(k) ?? null,
        set: async (k, v) => void store.set(k, v),
        del: async (...ks) => void ks.forEach((k) => store.delete(k)),
        quit: async () => undefined,
        // two-page SCAN to exercise the cursor loop
        scan: async (cursor, _m, pattern) => {
            const prefix = pattern.replace(/\*$/, "");
            const keys = [...store.keys()].filter((k) => k.startsWith(prefix));
            return cursor === "0" ? ["1", keys.slice(0, 1)] : ["0", keys];
        },
    };
}
(0, node_test_1.test)("BUG-1317 cacheDelPrefix drops every landing-templates variant and nothing else", async () => {
    const store = new Map();
    (0, redis_1.__setRedisClientForTests)(fakeRedis(store));
    try {
        await (0, redis_1.cacheSet)("landing:templates:v1:all:all:all", { templates: [1] });
        await (0, redis_1.cacheSet)("landing:templates:v1:photo:single:Sales", { templates: [2] });
        await (0, redis_1.cacheSet)("landing:templates:v1:none:double:all", { templates: [3] });
        await (0, redis_1.cacheSet)("admin:stats:v1", { ok: true });
        await (0, redis_1.cacheDelPrefix)("landing:templates:v1");
        strict_1.default.equal(await (0, redis_1.cacheGet)("landing:templates:v1:all:all:all"), null);
        strict_1.default.equal(await (0, redis_1.cacheGet)("landing:templates:v1:photo:single:Sales"), null);
        strict_1.default.equal(await (0, redis_1.cacheGet)("landing:templates:v1:none:double:all"), null);
        strict_1.default.deepEqual(await (0, redis_1.cacheGet)("admin:stats:v1"), { ok: true });
    }
    finally {
        (0, redis_1.__setRedisClientForTests)(null);
    }
});
(0, node_test_1.test)("cacheDelPrefix is a no-op without redis", async () => {
    (0, redis_1.__setRedisClientForTests)(null);
    await (0, redis_1.cacheDelPrefix)("landing:templates:v1");
});
