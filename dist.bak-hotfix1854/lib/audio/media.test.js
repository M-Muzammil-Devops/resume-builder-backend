"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const media_1 = require("./media");
const config_1 = require("./config");
const ALL = new Set(["aac", "alac", "libmp3lame", "libopus", "libvorbis", "flac", "wmav2", "ac3", "eac3", "pcm_s16le", "pcm_s16be", "libopencore_amrnb"]);
const enc = (s) => new TextEncoder().encode(s);
(0, node_test_1.test)("audio probe: audio stream found, default stream picked, container duration when the stream has none", () => {
    const r = (0, media_1.parseProbe)({
        format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "222.5" },
        streams: [
            { codec_type: "audio", codec_name: "aac", channels: 2, sample_rate: "44100" },
            { codec_type: "audio", codec_name: "ac3", channels: 6, sample_rate: "48000", disposition: { default: 1 } },
        ],
    }, 600);
    strict_1.default.ok(r.ok);
    if (!r.ok)
        return;
    strict_1.default.equal(r.info.codec, "ac3");
    strict_1.default.equal(r.info.streamIndex, 1);
    strict_1.default.equal(r.info.duration, 222.5);
    strict_1.default.equal(r.info.container, "mov");
    strict_1.default.equal(r.info.hasVideo, false);
});
(0, node_test_1.test)("audio probe: video + audio → hasVideo; cover art is not video; stream duration fallback", () => {
    const v = (0, media_1.parseProbe)({ format: { format_name: "matroska,webm" }, streams: [{ codec_type: "video" }, { codec_type: "audio", codec_name: "opus", duration: "12" }] }, 600);
    strict_1.default.ok(v.ok && v.info.hasVideo && v.info.duration === 12);
    const art = (0, media_1.parseProbe)({ format: { format_name: "mp3" }, streams: [{ codec_type: "audio", codec_name: "mp3" }, { codec_type: "video", disposition: { attached_pic: 1 } }] }, 600);
    strict_1.default.ok(art.ok && !art.info.hasVideo && art.info.duration === null);
});
(0, node_test_1.test)("audio probe: rejects no audio, playlists/concat, too long, unreadable", () => {
    const none = (0, media_1.parseProbe)({ format: { format_name: "mov,mp4" }, streams: [{ codec_type: "video" }] }, 600);
    strict_1.default.ok(!none.ok && none.status === 415 && none.code === "NO_AUDIO_STREAM");
    for (const f of ["hls", "concat", "ffconcat", "image2", "lavfi", "sdp", "tee", "dash"]) {
        const r = (0, media_1.parseProbe)({ format: { format_name: f }, streams: [{ codec_type: "audio", codec_name: "aac" }] }, 600);
        strict_1.default.ok(!r.ok && r.status === 415 && r.code === "UNSUPPORTED_FORMAT", f);
    }
    const long = (0, media_1.parseProbe)({ format: { format_name: "mp3", duration: "660" }, streams: [{ codec_type: "audio", codec_name: "mp3" }] }, 600);
    strict_1.default.ok(!long.ok && long.status === 422 && long.code === "TOO_LONG");
    const bad = (0, media_1.parseProbe)(null, 600);
    strict_1.default.ok(!bad.ok && bad.status === 422 && bad.code === "UNREADABLE_MEDIA");
});
(0, node_test_1.test)("audio sniff: rejects exe, zip, pdf, html, playlists and plain text; accepts media magic", () => {
    strict_1.default.ok((0, media_1.sniffReject)(enc("MZ\x90\x00 this is a windows binary")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("PK\x03\x04 zipzipzipzipzip")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("%PDF-1.7 aaaaaaaaaaaaa")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("<!DOCTYPE html><html></html>")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("#EXTM3U\n#EXTINF:10,\nC:\\Windows\\win.ini\n")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("ffconcat version 1.0\nfile 'C:/Windows/win.ini'\n")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("[playlist]\nFile1=http://example.com/a.mp3\n")));
    strict_1.default.ok((0, media_1.sniffReject)(enc("just some plain text that is long enough")));
    strict_1.default.equal((0, media_1.sniffReject)(new Uint8Array([0x49, 0x44, 0x33, 0x04, 0, 0, 0, 0, 0x10, 0xff, 0xfb, 0x90, 0x00, 0x00, 0x01, 0x02, 0x80])), null); // ID3/MP3
    const wav = new Uint8Array(44);
    wav.set(enc("RIFF"), 0);
    wav.set(enc("WAVEfmt "), 8);
    wav[16] = 16;
    strict_1.default.equal((0, media_1.sniffReject)(wav), null);
});
(0, node_test_1.test)("audio output mapping: same-as-input per codec, explicit choices, MP3 fallback note", () => {
    strict_1.default.equal((0, media_1.outputFor)("same", "aac", "mov", ALL).ext, "m4a");
    strict_1.default.equal((0, media_1.outputFor)("same", "alac", "mov", ALL).args.includes("alac"), true);
    strict_1.default.equal((0, media_1.outputFor)("same", "mp3", "mp3", ALL).ext, "mp3");
    strict_1.default.equal((0, media_1.outputFor)("same", "opus", "ogg", ALL).ext, "opus");
    strict_1.default.equal((0, media_1.outputFor)("same", "vorbis", "ogg", ALL).ext, "ogg");
    strict_1.default.equal((0, media_1.outputFor)("same", "flac", "flac", ALL).ext, "flac");
    strict_1.default.equal((0, media_1.outputFor)("same", "pcm_s16le", "wav", ALL).ext, "wav");
    strict_1.default.equal((0, media_1.outputFor)("same", "pcm_s16be", "aiff", ALL).ext, "aiff");
    strict_1.default.equal((0, media_1.outputFor)("same", "wmav2", "asf", ALL).ext, "wma");
    strict_1.default.equal((0, media_1.outputFor)("same", "ac3", "ac3", ALL).ext, "ac3");
    strict_1.default.equal((0, media_1.outputFor)("same", "amr_nb", "amr", ALL).sampleRate, 8000);
    const noAmr = (0, media_1.outputFor)("same", "amr_nb", "amr", new Set(["libmp3lame"]));
    strict_1.default.equal(noAmr.ext, "mp3");
    strict_1.default.match(noAmr.note || "", /AMR encoder unavailable/);
    strict_1.default.match((0, media_1.outputFor)("same", "ape", "ape", ALL).note || "", /APE cannot be written/);
    strict_1.default.equal((0, media_1.outputFor)("wav", "aac", "mov", ALL).ext, "wav");
    strict_1.default.equal((0, media_1.outputFor)("flac", "aac", "mov", ALL).ext, "flac");
    strict_1.default.equal((0, media_1.outputFor)("mp3", "flac", "flac", ALL).ext, "mp3");
});
(0, node_test_1.test)("audio strength mapping per engine", () => {
    strict_1.default.equal((0, media_1.dfAttenLimit)(100), 18); // round25: capped, never "unlimited"
    strict_1.default.equal((0, media_1.dfAttenLimit)(0), 6);
    strict_1.default.equal((0, media_1.dfAttenLimit)(80), 15);
    strict_1.default.equal((0, media_1.fallbackFilter)("rnnoise", 60), "arnndn=m=sh.rnnn:mix=0.78");
    strict_1.default.equal((0, media_1.fallbackFilter)("rnnoise", 50, "../evil:x.rnnn"), "arnndn=m=..evilx.rnnn:mix=0.75");
    strict_1.default.equal((0, media_1.fallbackFilter)("afftdn", 100), "afftdn=nr=18:nf=-30:tn=1");
});
(0, node_test_1.test)("audio ffmpeg args: arrays only, protocol whitelist, server paths only", () => {
    const dec = (0, media_1.decodeArgs)("D:\\tmp\\a\\input", "D:\\tmp\\a\\dec.wav", 1, 600);
    strict_1.default.ok(Array.isArray(dec));
    strict_1.default.deepEqual(dec.slice(dec.indexOf("-protocol_whitelist"), dec.indexOf("-protocol_whitelist") + 2), ["-protocol_whitelist", "file,pipe"]);
    strict_1.default.ok(dec.includes("file:D:\\tmp\\a\\input"));
    strict_1.default.ok(dec.includes("0:a:1"));
    strict_1.default.ok(dec.includes("-vn"));
    for (const args of [dec, (0, media_1.probeArgs)("x"), (0, media_1.encodeArgs)("a", "b", (0, media_1.outputFor)("mp3", "", "", ALL), 2), (0, media_1.previewArgs)("a", "b")]) {
        strict_1.default.ok(args.includes("-protocol_whitelist"));
        strict_1.default.ok(args.every((a) => typeof a === "string" && !a.includes("&&") && !a.includes("|") || a === "file,pipe"));
    }
    strict_1.default.ok((0, media_1.encodeArgs)("a", "b", (0, media_1.outputFor)("same", "amr_nb", "amr", ALL), 2).join(" ").includes("-ac 1"));
});
(0, node_test_1.test)("audio metrics parsing + mode fallback", () => {
    // The retired "voice" (Voice clean) mode and unknown values fall back to plain noise removal.
    strict_1.default.equal((0, media_1.parseMode)("conversation"), "conversation");
    strict_1.default.equal((0, media_1.parseMode)("noise"), "noise");
    strict_1.default.equal((0, media_1.parseMode)("voice"), "noise");
    strict_1.default.equal((0, media_1.parseMode)(undefined), "noise");
    const met = (0, media_1.parseMetrics)("[Parsed_astats_0] Overall\nNoise floor dB: -48.123\n[Parsed_ebur128_1] Summary:\n  Integrated loudness:\n    I:         -16.2 LUFS\n");
    strict_1.default.deepEqual(met, { noiseFloorDb: -48.1, lufs: -16.2 });
    strict_1.default.deepEqual((0, media_1.parseMetrics)("Noise floor dB: -inf\n I: -70.0 LUFS"), { noiseFloorDb: null, lufs: null });
});
(0, node_test_1.test)("audio filename sanitizer + Content-Disposition + range", () => {
    strict_1.default.equal((0, media_1.safeBaseName)('in"ter\\view/../café?.m4a'), "inter_view_.._café_");
    strict_1.default.equal((0, media_1.safeBaseName)(".m4a"), "audio");
    strict_1.default.equal((0, media_1.safeBaseName)("x".repeat(200) + ".mp3").length, 80);
    const cd = (0, media_1.contentDisposition)('my "talk"\r\n.wav', "mp3");
    strict_1.default.ok(!/[\r\n]/.test(cd));
    strict_1.default.match(cd, /^attachment; filename="my talk-clean\.mp3"; filename\*=UTF-8''my%20talk-clean\.mp3$/);
    strict_1.default.deepEqual((0, media_1.parseRange)("bytes=0-99", 1000), { start: 0, end: 99 });
    strict_1.default.deepEqual((0, media_1.parseRange)("bytes=900-", 1000), { start: 900, end: 999 });
    strict_1.default.deepEqual((0, media_1.parseRange)("bytes=-100", 1000), { start: 900, end: 999 });
    strict_1.default.equal((0, media_1.parseRange)("bytes=2000-", 1000), "invalid");
    strict_1.default.equal((0, media_1.parseRange)(undefined, 1000), null);
});
(0, node_test_1.test)("audio config: defaults and env names", () => {
    const c = (0, config_1.loadAudioConfig)({});
    strict_1.default.equal(c.maxBytes, 100 * 1024 * 1024); // round23: 100 MB / 20 min
    strict_1.default.equal(c.maxSeconds, 1200);
    strict_1.default.equal(c.uploadsPerHour, 10);
    strict_1.default.equal(c.ttlMs, 3_600_000);
    strict_1.default.ok(!c.tmpDir.includes("uploads"));
    const d = (0, config_1.loadAudioConfig)({ AUDIO_MAX_MB: "5", AUDIO_MAX_SECONDS: "30", FFMPEG_PATH: "C:/ff/ffmpeg.exe" });
    strict_1.default.equal(d.maxBytes, 5 * 1024 * 1024);
    strict_1.default.equal(d.maxSeconds, 30);
    strict_1.default.equal(d.ffmpegPath, "C:/ff/ffmpeg.exe");
});
(0, node_test_1.test)("audio waveform peaks from PCM", () => {
    const pcm = Buffer.alloc(2 * 1000);
    pcm.writeInt16LE(16384, 2 * 10);
    pcm.writeInt16LE(-32768, 2 * 990);
    const p = (0, media_1.peaksFromPcm)(pcm, 10);
    strict_1.default.equal(p.length, 10);
    strict_1.default.equal(p[0], 0.5);
    strict_1.default.equal(p[9], 1);
    strict_1.default.equal(p[5], 0);
    strict_1.default.deepEqual((0, media_1.peaksFromPcm)(Buffer.alloc(0), 4), [0, 0, 0, 0]);
});
(0, node_test_1.test)("audio duration (sharafat-voice-karachi.mp4): audio-only MP4 uses the AUDIO stream, not the container header", () => {
    // Audio-only .mp4 whose container/movie header claims 25 min while the audio track is 6:30.
    const r = (0, media_1.parseProbe)({
        format: { format_name: "mov,mp4,m4a,3gp,3g2,mj2", duration: "1500.000000" },
        streams: [
            { codec_type: "audio", codec_name: "aac", channels: 1, sample_rate: "48000", duration: "390.016000", disposition: { default: 1 } },
            { codec_type: "data", codec_name: "bin_data", duration: "1500.0" },
        ],
    }, 600);
    strict_1.default.ok(r.ok, "must not be rejected as too long");
    if (!r.ok)
        return;
    strict_1.default.equal(r.info.duration, 390.016);
    strict_1.default.equal(r.info.hasVideo, false);
    strict_1.default.equal(r.info.container, "mov");
});
(0, node_test_1.test)("audio duration: duration_ts × time_base, then container; N/A / NaN / Infinity / ms-sized values are unknown", () => {
    strict_1.default.equal((0, media_1.audioDuration)({ duration_ts: 2646000, time_base: "1/44100" }, { duration: "999" }), 60);
    strict_1.default.equal((0, media_1.audioDuration)({ duration: "N/A" }, { duration: "42.5" }), 42.5);
    strict_1.default.equal((0, media_1.audioDuration)({ duration: "N/A" }, { duration: "N/A" }), null);
    strict_1.default.equal((0, media_1.audioDuration)(undefined, undefined), null);
    for (const v of ["N/A", "nan", "NaN", "inf", "Infinity", "-5", "0", "", null, undefined, Number.NaN, Number.POSITIVE_INFINITY, "12abc"]) {
        strict_1.default.equal((0, media_1.positive)(v), null, String(v));
    }
    strict_1.default.equal((0, media_1.positive)("7.5"), 7.5);
    strict_1.default.equal((0, media_1.positive)(1e12), null); // absurd (ms/timebase mix-up) → unknown, not "too long"
    const unknown = (0, media_1.parseProbe)({ format: { format_name: "mov,mp4", duration: "N/A" }, streams: [{ codec_type: "audio", codec_name: "aac", duration: "N/A" }] }, 600);
    strict_1.default.ok(unknown.ok && unknown.info.duration === null);
});
(0, node_test_1.test)("audio duration: cover art (attached_pic or still-image codec) is not video", () => {
    const r = (0, media_1.parseProbe)({ format: { format_name: "mov,mp4,m4a" }, streams: [{ codec_type: "audio", codec_name: "aac", duration: "30" }, { codec_type: "video", codec_name: "mjpeg" }] }, 600);
    strict_1.default.ok(r.ok && r.info.hasVideo === false);
    const v = (0, media_1.parseProbe)({ format: { format_name: "mov,mp4" }, streams: [{ codec_type: "video", codec_name: "h264" }, { codec_type: "audio", codec_name: "aac", duration: "30" }] }, 600);
    strict_1.default.ok(v.ok && v.info.hasVideo === true);
});
(0, node_test_1.test)("audio duration: too long carries the detected length; measuring parses ffmpeg -progress", () => {
    const long = (0, media_1.parseProbe)({ format: { format_name: "mov,mp4" }, streams: [{ codec_type: "audio", codec_name: "aac", duration: "700.4" }] }, 600);
    strict_1.default.ok(!long.ok && long.code === "TOO_LONG" && long.duration === 700.4 && long.info?.streamIndex === 0);
    if (!long.ok)
        strict_1.default.equal(long.message, "This recording is 11:40 long. The limit is 10 minutes.");
    strict_1.default.equal((0, media_1.tooLongMessage)(65, 600), "This recording is 1:05 long. The limit is 10 minutes.");
    strict_1.default.equal((0, media_1.parseProgressSeconds)("out_time_us=1000000\nout_time_ms=1000000\nprogress=continue\nout_time_us=390016000\nout_time_us=N/A\nprogress=end\n"), 390.016);
    strict_1.default.equal((0, media_1.parseProgressSeconds)("out_time_us=N/A\nprogress=end\n"), null);
    const a = (0, media_1.measureArgs)("C:/tmp/in", 1);
    strict_1.default.deepEqual(a.slice(a.indexOf("-map"), a.indexOf("-map") + 2), ["-map", "0:a:1"]);
    strict_1.default.ok(a.includes("copy") && a.includes("pipe:1") && a.includes("file:C:/tmp/in") && a.includes("file,pipe"));
});
(0, node_test_1.test)("BUG-1324 upload names: percent-decoded, control chars/quotes stripped, Unicode kept, ASCII fallback", () => {
    strict_1.default.equal((0, media_1.cleanUploadName)("Caf%C3%A9%20talk.mp3"), "Café talk.mp3");
    strict_1.default.equal((0, media_1.cleanUploadName)("bad%E0%A4%A.mp3"), "bad%E0%A4%A.mp3"); // invalid encoding kept as is
    strict_1.default.equal((0, media_1.cleanUploadName)('a\r\nb"c\'d`e\u0007f.wav'), "abcdef.wav");
    strict_1.default.equal((0, media_1.cleanUploadName)("..\\..\\x/y.mp3"), ".._.._x_y.mp3");
    strict_1.default.equal((0, media_1.cleanUploadName)(""), "audio");
    strict_1.default.equal((0, media_1.safeBaseName)("شرافت کراچی.mp4"), "شرافت کراچی");
    strict_1.default.equal((0, media_1.safeBaseName)("Señor_日本語.m4a"), "Señor_日本語");
    strict_1.default.equal((0, media_1.asciiFileName)("Café talk-clean.mp3"), "Cafe talk-clean.mp3");
    strict_1.default.equal((0, media_1.asciiFileName)("شرافت-clean.m4a"), "-clean.m4a");
    const cd = (0, media_1.contentDisposition)("Caf%C3%A9 (1)'s.mp3", "mp3");
    strict_1.default.equal(cd, "attachment; filename=\"Cafe _1_s-clean.mp3\"; filename*=UTF-8''Caf%C3%A9%20_1_s-clean.mp3");
    const urdu = (0, media_1.contentDisposition)("شرافت.mp4", "m4a");
    strict_1.default.match(urdu, /^attachment; filename="[\x20-\x7e]+"; filename\*=UTF-8''%D8%B4/);
    strict_1.default.ok(!/[\r\n]/.test((0, media_1.contentDisposition)("a\r\nSet-Cookie: x.mp3", "mp3")));
});
(0, node_test_1.test)("BUG-1325 output sample rate follows the input (48 kHz cap, encoder rate sets)", () => {
    const wav = (0, media_1.outputFor)("wav", "", "", ALL);
    const mp3 = (0, media_1.outputFor)("mp3", "", "", ALL);
    const flac = (0, media_1.outputFor)("flac", "", "", ALL);
    strict_1.default.equal((0, media_1.outputSampleRate)(wav, 44100), 44100);
    strict_1.default.equal((0, media_1.outputSampleRate)(wav, 16000), 16000);
    strict_1.default.equal((0, media_1.outputSampleRate)(wav, 96000), 48000);
    strict_1.default.equal((0, media_1.outputSampleRate)(wav, 0), 48000);
    strict_1.default.equal((0, media_1.outputSampleRate)(flac, 22050), 22050);
    strict_1.default.equal((0, media_1.outputSampleRate)(mp3, 44100), 44100);
    strict_1.default.equal((0, media_1.outputSampleRate)(mp3, 37800), 44100);
    strict_1.default.equal((0, media_1.outputSampleRate)((0, media_1.outputFor)("same", "opus", "ogg", ALL), 44100), 48000);
    strict_1.default.equal((0, media_1.outputSampleRate)((0, media_1.outputFor)("same", "opus", "ogg", ALL), 16000), 16000);
    strict_1.default.equal((0, media_1.outputSampleRate)((0, media_1.outputFor)("same", "ac3", "ac3", ALL), 22050), 32000);
    strict_1.default.equal((0, media_1.outputSampleRate)((0, media_1.outputFor)("same", "aac", "mov,mp4", ALL), 44100), 44100);
    strict_1.default.equal((0, media_1.outputSampleRate)((0, media_1.outputFor)("same", "amr_nb", "amr", ALL), 48000), 8000);
    const a = (0, media_1.encodeArgs)("in", "out", wav, 2, 44100);
    strict_1.default.equal(a[a.indexOf("-ar") + 1], "44100");
});
(0, node_test_1.test)("strength: integer 0..100 only", () => {
    strict_1.default.equal((0, media_1.parseStrength)(undefined), 80);
    strict_1.default.equal((0, media_1.parseStrength)(""), 80);
    strict_1.default.equal((0, media_1.parseStrength)("0"), 0);
    strict_1.default.equal((0, media_1.parseStrength)("100"), 100);
    strict_1.default.equal((0, media_1.parseStrength)(" 55 "), 55);
    for (const v of ["101", "-1", "50.5", "1e2", "abc", "0x10", "1000", "NaN"])
        strict_1.default.equal((0, media_1.parseStrength)(v), null, v);
});
