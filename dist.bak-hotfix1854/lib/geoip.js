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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.geoDbPath = geoDbPath;
exports.geoDbAvailable = geoDbAvailable;
exports.isPrivateIp = isPrivateIp;
exports.lookupIp = lookupIp;
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const net_1 = __importDefault(require("net"));
const env_1 = require("../config/env");
const EMPTY = { city: null, region: null, country: null, countryCode: null };
let reader = null;
let loading = null;
let idleTimer = null;
let missingLogged = false;
function geoDbPath() {
    return path_1.default.resolve(env_1.env.geoipDbPath);
}
function geoDbAvailable() {
    try {
        return fs_1.default.statSync(geoDbPath()).size > 0;
    }
    catch {
        return false;
    }
}
/** Loopback, private, link-local and CGNAT addresses never resolve to a place. */
function isPrivateIp(ip) {
    const v = ip.replace(/^::ffff:/, "");
    if (net_1.default.isIPv4(v)) {
        const [a, b] = v.split(".").map(Number);
        return (a === 10 || a === 127 || a === 0 ||
            (a === 172 && b >= 16 && b <= 31) ||
            (a === 192 && b === 168) ||
            (a === 169 && b === 254) ||
            (a === 100 && b >= 64 && b <= 127));
    }
    if (net_1.default.isIPv6(v)) {
        const low = v.toLowerCase();
        return low === "::1" || low === "::" || low.startsWith("fc") || low.startsWith("fd") || low.startsWith("fe80");
    }
    return true;
}
function touch() {
    if (idleTimer)
        clearTimeout(idleTimer);
    idleTimer = setTimeout(() => {
        reader = null;
        idleTimer = null;
    }, env_1.env.geoipIdleMs);
    idleTimer.unref?.();
}
async function getReader() {
    if (reader) {
        touch();
        return reader;
    }
    if (!geoDbAvailable()) {
        if (!missingLogged) {
            missingLogged = true;
            console.warn(`[geoip] ${geoDbPath()} not found; run "npm run geoip:update". Locations stay empty.`);
        }
        return null;
    }
    loading ??= (async () => {
        try {
            const maxmind = await Promise.resolve().then(() => __importStar(require("maxmind")));
            // watchForUpdates off: the refresh script swaps the file and the idle unload picks it up.
            reader = await maxmind.open(geoDbPath(), { watchForUpdates: false, cache: { max: 2000 } });
            touch();
            return reader;
        }
        catch (err) {
            console.warn(`[geoip] could not open database: ${err instanceof Error ? err.message : String(err)}`);
            return null;
        }
        finally {
            loading = null;
        }
    })();
    return loading;
}
async function lookupIp(ip) {
    const value = String(ip || "").trim().replace(/^::ffff:/, "");
    if (!value || !net_1.default.isIP(value) || isPrivateIp(value))
        return EMPTY;
    const db = await getReader();
    if (!db)
        return EMPTY;
    try {
        const hit = db.get(value);
        if (!hit)
            return EMPTY;
        return {
            city: hit.city?.names?.en ?? null,
            region: hit.subdivisions?.[0]?.names?.en ?? null,
            country: hit.country?.names?.en ?? null,
            countryCode: hit.country?.iso_code ?? null,
        };
    }
    catch {
        return EMPTY;
    }
}
