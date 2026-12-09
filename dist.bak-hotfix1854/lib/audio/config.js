"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.DEFAULT_MAX_SECONDS = exports.DEFAULT_MAX_MB = void 0;
exports.normalizeDevice = normalizeDevice;
exports.loadAudioConfig = loadAudioConfig;
const node_path_1 = __importDefault(require("node:path"));
function num(v, fallback) {
    const n = Number(v);
    return v !== undefined && v !== "" && Number.isFinite(n) && n > 0 ? n : fallback;
}
/** Defaults: 100 MB, 20 minutes (override with AUDIO_MAX_MB / AUDIO_MAX_SECONDS). */
exports.DEFAULT_MAX_MB = 100;
exports.DEFAULT_MAX_SECONDS = 1200;
function normalizeDevice(v) {
    const d = (v || "cpu").trim().toLowerCase();
    return d === "cuda" || d === "auto" ? d : "cpu";
}
/** Audio tool settings. Every knob comes from env (names in README); paths never come from user input. */
function loadAudioConfig(e = process.env) {
    const root = process.cwd();
    const workerDir = node_path_1.default.resolve(root, "audio-worker");
    const venvPython = node_path_1.default.join(workerDir, ".venv", process.platform === "win32" ? "Scripts/python.exe" : "bin/python");
    return {
        ffmpegPath: e.FFMPEG_PATH || "ffmpeg",
        ffprobePath: e.FFPROBE_PATH || "ffprobe",
        pythonPath: e.AUDIO_PYTHON || venvPython,
        workerPath: e.AUDIO_WORKER || node_path_1.default.join(workerDir, "worker.py"),
        rnnoiseModel: e.AUDIO_RNNOISE_MODEL || node_path_1.default.join(workerDir, "models", "sh.rnnn"),
        engine: (e.AUDIO_ENGINE || "auto").toLowerCase(),
        device: normalizeDevice(e.AUDIO_DEVICE),
        tmpDir: node_path_1.default.resolve(root, e.AUDIO_TMP_DIR || "tmp/audio"),
        maxBytes: Math.round(num(e.AUDIO_MAX_MB, exports.DEFAULT_MAX_MB) * 1024 * 1024),
        maxSeconds: num(e.AUDIO_MAX_SECONDS, exports.DEFAULT_MAX_SECONDS),
        // Round 27: AUDIO_HOURLY_LIMIT (AUDIO_UPLOADS_PER_HOUR still read as the older name). Default 10.
        uploadsPerHour: Math.floor(num(e.AUDIO_HOURLY_LIMIT || e.AUDIO_UPLOADS_PER_HOUR, 10)),
        ttlMs: num(e.AUDIO_TTL_MINUTES, 60) * 60_000,
        maxQueue: num(e.AUDIO_MAX_QUEUE, 20),
        minFreeBytes: num(e.AUDIO_MIN_FREE_MB, 2048) * 1024 * 1024,
        // AUDIO_WORKER_IDLE_MIN: stop the python worker after this many idle minutes (default 10, 0 = never).
        workerIdleMs: Math.max(0, num(e.AUDIO_WORKER_IDLE_MIN, 10)) * 60_000,
        maxJobMs: num(e.AUDIO_MAX_JOB_MINUTES, 30) * 60_000,
    };
}
