"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const media_1 = require("./media");
const previewToken_1 = require("./previewToken");
const ALL = new Set(["libmp3lame", "aac", "libopus", "flac", "pcm_s16le", "ac3", "eac3", "wmav2", "libvorbis"]);
(0, node_test_1.test)("BUG-1340/1343: strength → DFN attenuation cap is 6-18 dB, graded, monotonic; default 80 → 15 dB", () => {
    strict_1.default.equal((0, media_1.dfAttenLimit)(0), 6);
    strict_1.default.equal((0, media_1.dfAttenLimit)(20), 8.4);
    strict_1.default.equal((0, media_1.dfAttenLimit)(50), 12);
    strict_1.default.equal((0, media_1.dfAttenLimit)(80), 15);
    strict_1.default.equal((0, media_1.dfAttenLimit)(100), 18);
    for (let s = 1; s <= 100; s++) {
        strict_1.default.ok((0, media_1.dfAttenLimit)(s) > (0, media_1.dfAttenLimit)(s - 1), `monotonic at ${s}`);
        strict_1.default.ok((0, media_1.dfAttenLimit)(s) <= 18 && (0, media_1.dfAttenLimit)(s) >= 6);
        strict_1.default.notEqual((0, media_1.dfAttenLimit)(s), null);
    }
    // Noticeably graded: 20 / 50 / 80 differ by >= 3 dB each (QA: 50 and 80 sounded the same, 20 cut 26 dB).
    strict_1.default.ok((0, media_1.dfAttenLimit)(50) - (0, media_1.dfAttenLimit)(20) >= 3);
    strict_1.default.ok((0, media_1.dfAttenLimit)(80) - (0, media_1.dfAttenLimit)(50) >= 3);
});
(0, node_test_1.test)("BUG-1340: Keep all voices (conversation) = 8-12 dB cap + 10 % dry; gentle strengths blend a little dry", () => {
    strict_1.default.equal((0, media_1.dfAttenLimit)(0, "conversation"), 8);
    strict_1.default.equal((0, media_1.dfAttenLimit)(80, "conversation"), 11.2);
    strict_1.default.equal((0, media_1.dfAttenLimit)(100, "conversation"), 12);
    strict_1.default.equal((0, media_1.dryMix)(80, "conversation"), 0.1);
    strict_1.default.equal((0, media_1.dryMix)(0), 0.15);
    strict_1.default.equal((0, media_1.dryMix)(20), 0.09);
    strict_1.default.equal((0, media_1.dryMix)(50), 0);
    strict_1.default.equal((0, media_1.dryMix)(80), 0);
    // Fallback engines get the same cap.
    strict_1.default.equal((0, media_1.fallbackFilter)("afftdn", 80), "afftdn=nr=15:nf=-30:tn=1");
    strict_1.default.equal((0, media_1.fallbackFilter)("rnnoise", 80), "arnndn=m=sh.rnnn:mix=0.82");
    strict_1.default.equal((0, media_1.fallbackFilter)("rnnoise", 80, "sh.rnnn", "conversation"), "arnndn=m=sh.rnnn:mix=0.72");
});
(0, node_test_1.test)("BUG-1340: stereo is decoded as stereo (worker splits differing channels), mono stays mono", () => {
    const st = (0, media_1.decodeArgs)("a", "b", 0, 600, 2);
    strict_1.default.equal(st[st.indexOf("-ac") + 1], "2");
    const mo = (0, media_1.decodeArgs)("a", "b", 0, 600);
    strict_1.default.equal(mo[mo.indexOf("-ac") + 1], "1");
});
(0, node_test_1.test)("BUG-1342: 'Same as input' keeps the input bit rate (48 kbps AAC → 48k AAC, not 192k)", () => {
    const raw = { format: { format_name: "mov,mp4,m4a", duration: "942", bit_rate: "49950" }, streams: [{ codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "48000", bit_rate: "48000" }] };
    const r = (0, media_1.parseProbe)(raw, 1200);
    strict_1.default.ok(r.ok);
    if (!r.ok)
        return;
    strict_1.default.equal(r.info.bitRateK, 48);
    const spec = (0, media_1.outputFor)("same", "aac", "mov", ALL, r.info.bitRateK);
    strict_1.default.equal(spec.args[spec.args.indexOf("-b:a") + 1], "48k");
    strict_1.default.equal(spec.args.filter((a) => a === "-b:a").length, 1);
    strict_1.default.equal((0, media_1.sameBitrateK)("mp3", 70), 80);
    strict_1.default.equal((0, media_1.sameBitrateK)("mp3", 400), 320);
    strict_1.default.equal((0, media_1.sameBitrateK)("aac", 20), 32);
    strict_1.default.equal((0, media_1.sameBitrateK)("opus", 24), 24);
    strict_1.default.equal((0, media_1.sameBitrateK)("aac", null), null);
    // Unknown bit rate keeps the old default; explicit MP3 choice is unchanged.
    const def = (0, media_1.outputFor)("same", "aac", "mov", ALL, null);
    strict_1.default.equal(def.args[def.args.indexOf("-b:a") + 1], "192k");
    const mp3same = (0, media_1.outputFor)("same", "mp3", "mp3", ALL, 128);
    strict_1.default.equal(mp3same.args[mp3same.args.indexOf("-b:a") + 1], "128k");
    strict_1.default.ok(!mp3same.args.includes("-q:a"));
    strict_1.default.ok((0, media_1.outputFor)("mp3", "aac", "mov", ALL, 48).args.includes("-q:a"));
});
(0, node_test_1.test)("BUG-1341: preview is mono MP3 at 48 kbps, never above the source bit rate", () => {
    strict_1.default.equal((0, media_1.previewBitrateK)(null), 48);
    strict_1.default.equal((0, media_1.previewBitrateK)(320), 48);
    strict_1.default.equal((0, media_1.previewBitrateK)(40), 32);
    strict_1.default.equal((0, media_1.previewBitrateK)(12), 16);
    const a = (0, media_1.previewArgs)("in", "out", 48);
    strict_1.default.equal(a[a.indexOf("-ac") + 1], "1");
    strict_1.default.equal(a[a.indexOf("-b:a") + 1], "48k");
    const low = (0, media_1.previewArgs)("in", "out", 20);
    strict_1.default.equal(low[low.indexOf("-ar") + 1], "24000");
});
function pcm(levels, win = 400, seed = 7) {
    // White-ish noise windows at the given dBFS levels (deterministic LCG).
    const buf = Buffer.alloc(levels.length * win * 2);
    let x = seed;
    levels.forEach((db, w) => {
        const amp = 10 ** (db / 20) * Math.sqrt(3) * 32767;
        for (let i = 0; i < win; i++) {
            x = (x * 1103515245 + 12345) % 2147483648;
            buf.writeInt16LE(Math.max(-32768, Math.min(32767, Math.round(((x / 2147483648) * 2 - 1) * amp))), (w * win + i) * 2);
        }
    });
    return buf;
}
(0, node_test_1.test)("BUG-1344: background level = quiet windows of the original, compared on the same windows after cleaning", () => {
    // 70 % speech at -25 dBFS, 30 % background at -56 dBFS, plus digital silence that must be ignored.
    const before = [...Array(70).fill(-25), ...Array(30).fill(-56), ...Array(20).fill(-200)];
    const after = [...Array(70).fill(-27), ...Array(30).fill(-71), ...Array(20).fill(-200)];
    const lb = (0, media_1.windowLevelsDb)(pcm(before.map((v) => (v < -150 ? -400 : v))));
    const la = (0, media_1.windowLevelsDb)(pcm(after.map((v) => (v < -150 ? -400 : v))));
    const bg = (0, media_1.backgroundLevels)(lb, la);
    strict_1.default.ok(bg.beforeDb > -58 && bg.beforeDb < -54, String(bg.beforeDb));
    strict_1.default.ok(bg.afterDb > -73 && bg.afterDb < -69, String(bg.afterDb));
    // Not the astats-style digital floor (-100 dB and below).
    strict_1.default.ok(bg.beforeDb > -100 && bg.afterDb > -100);
    strict_1.default.deepEqual((0, media_1.backgroundLevels)([-200, -200], [-200, -200]), { beforeDb: null, afterDb: null });
});
(0, node_test_1.test)("BUG-1341: preview signer binds job + track + user + expiry", () => {
    const s = (0, previewToken_1.makePreviewSigner)("unit-test-secret-0123456789");
    const now = 1_800_000_000_000;
    const id = "11111111-1111-4111-8111-111111111111";
    const { path, exp } = s.sign(id, "clean", "u1", now);
    const sig = path.split("/").pop();
    strict_1.default.equal(s.verify(id, "clean", "u1", exp, sig, now), "ok");
    strict_1.default.equal(s.verify(id, "clean", "u2", exp, sig, now), "bad");
    strict_1.default.equal(s.verify(id, "original", "u1", exp, sig, now), "bad");
    strict_1.default.equal(s.verify(id, "clean", "u1", exp + 1, sig, now), "bad");
    strict_1.default.equal(s.verify(id, "clean", "u1", exp, sig, now + 301_000), "expired");
    strict_1.default.equal(s.verify(id, "clean", "u1", exp, "x", now), "bad");
    // Another secret (e.g. after a restart) never validates old links.
    strict_1.default.equal((0, previewToken_1.makePreviewSigner)("another-secret-abcdefghij").verify(id, "clean", "u1", exp, sig, now), "bad");
});
