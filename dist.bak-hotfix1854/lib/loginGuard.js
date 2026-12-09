"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.loginBlocked = loginBlocked;
exports.recordLoginFailure = recordLoginFailure;
exports.clearLoginFailures = clearLoginFailures;
exports.hitLimit = hitLimit;
const WINDOW_MS = 15 * 60 * 1000;
const MAX_FAILS = 5;
const buckets = new Map();
function key(ip, email) {
    return `${ip}|${email}`;
}
function current(ip, email) {
    const id = key(ip, email);
    const row = buckets.get(id);
    if (!row || row.resetAt < Date.now()) {
        const fresh = { count: 0, resetAt: Date.now() + WINDOW_MS };
        buckets.set(id, fresh);
        return fresh;
    }
    return row;
}
/** Lockout is per account. A spoofed X-Forwarded-For must not open a new bucket. */
function loginBlocked(email) {
    return current("account", email).count >= MAX_FAILS;
}
function recordLoginFailure(email) {
    const row = current("account", email);
    row.count += 1;
}
function clearLoginFailures(email) {
    buckets.delete(key("account", email));
}
const hits = new Map();
function hitLimit(bucket, limit, windowMs) {
    const now = Date.now();
    const recent = (hits.get(bucket) ?? []).filter((stamp) => now - stamp < windowMs);
    if (recent.length >= limit) {
        hits.set(bucket, recent);
        return true;
    }
    recent.push(now);
    hits.set(bucket, recent);
    return false;
}
