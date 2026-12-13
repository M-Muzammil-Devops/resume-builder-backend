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
const node_test_1 = require("node:test");
const strict_1 = __importDefault(require("node:assert/strict"));
const resumeSchema_1 = require("./resumeSchema");
const resumeContent_1 = require("./resumeContent");
const resumes_1 = require("../routes/resumes");
const emailTemplates_1 = require("./emailTemplates");
const PNG = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 13, 0x49, 0x48, 0x44, 0x52]).toString("base64");
const JPEG = Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 16, 0x4a, 0x46, 0x49, 0x46]).toString("base64");
(0, node_test_1.test)("BUG-1401 photoUrl keeps real raster images and the app's own uploads", () => {
    strict_1.default.equal((0, resumeSchema_1.safeImageUrl)(`data:image/png;base64,${PNG}`), `data:image/png;base64,${PNG}`);
    strict_1.default.equal((0, resumeSchema_1.safeImageUrl)(`data:image/jpeg;base64,${JPEG}`), `data:image/jpeg;base64,${JPEG}`);
    strict_1.default.equal((0, resumeSchema_1.safeImageUrl)("/uploads/previews/a_b.png"), "/uploads/previews/a_b.png");
    strict_1.default.equal((0, resumeSchema_1.safeImageUrl)("https://cdn.example.com/me.webp"), "https://cdn.example.com/me.webp");
    strict_1.default.equal((0, resumeSchema_1.safeImageUrl)(""), "");
});
(0, node_test_1.test)("BUG-1401 photoUrl rejects script, SVG, disguised HTML and private hosts", () => {
    const svg = Buffer.from('<svg onload="alert(1)"><script>alert(1)</script></svg>').toString("base64");
    const html = Buffer.from("<html><script>alert(1)</script></html>").toString("base64");
    for (const bad of [
        "javascript:alert(1)",
        `data:image/svg+xml;base64,${svg}`,
        `data:image/png;base64,${html}`,
        `data:image/png;base64,${svg}`,
        `data:image/jpeg;base64,${PNG}`,
        "data:text/html,<script>alert(1)</script>",
        "http://127.0.0.1:3000/x.png",
        "https://127.0.0.1/x.png",
        "https://localhost/x.png",
        "https://10.0.0.5/x.png",
        "https://192.168.1.1/x.png",
        "https://169.254.169.254/latest",
        "https://[::1]/x.png",
        "https://intranet/x.png",
        "https://example.com/x.svg",
        "http://example.com/x.png",
        "/uploads/../.env",
        "//evil.com/x.png",
    ]) {
        strict_1.default.equal((0, resumeSchema_1.safeImageUrl)(bad), "", bad);
    }
    strict_1.default.equal((0, resumeSchema_1.isPrivateHost)("172.20.0.1"), true);
    strict_1.default.equal((0, resumeSchema_1.isPrivateHost)("example.com"), false);
});
(0, node_test_1.test)("BUG-1401 unknown keys are dropped, known ones kept", () => {
    const out = (0, resumeSchema_1.pruneResumeContent)({
        sections: [
            {
                id: "h", type: "header", title: "", fullName: "A", photoUrl: "", photo: "x", image: "y", avatar: "z",
                contact: { email: "a@b.co", evil: "1" }, settings: { photo: true, onload: "x" },
            },
            { id: "e", type: "experience", title: "Experience", items: [{ id: "1", title: "Dev", bullets: ["a"], extra: 1, projects: [{ id: "p", name: "n", description: "d", x: 1 }] }] },
            { id: "s", type: "skills", title: "Skills", categories: [{ id: "c", name: "n", skills: ["k"], bad: 1 }] },
        ],
        leftColumnIds: ["h"],
        rightColumnIds: [],
        injected: true,
    });
    strict_1.default.equal(out.injected, undefined);
    const [header, exp, skills] = out.sections;
    strict_1.default.deepEqual(Object.keys(header).sort(), ["contact", "fullName", "id", "photoUrl", "settings", "title", "type"]);
    strict_1.default.deepEqual(header.contact, { email: "a@b.co" });
    strict_1.default.deepEqual(header.settings, { photo: true });
    const item = exp.items[0];
    strict_1.default.equal(item.extra, undefined);
    strict_1.default.deepEqual(item.projects, [{ id: "p", name: "n", description: "d" }]);
    strict_1.default.deepEqual(skills.categories, [{ id: "c", name: "n", skills: ["k"] }]);
});
(0, node_test_1.test)("BUG-1401 a stored photo is not truncated and a bad one is blanked", () => {
    const big = `data:image/png;base64,${PNG}${"A".repeat(5000)}`;
    const kept = (0, resumeContent_1.storedResumeContent)({ sections: [{ id: "h", type: "header", title: "", fullName: "A", contact: {}, photoUrl: big }] });
    strict_1.default.equal(kept.sections[0].photoUrl.length, big.length);
    const blank = (0, resumeContent_1.storedResumeContent)({ sections: [{ id: "h", type: "header", title: "", fullName: "A", contact: {}, photoUrl: "javascript:alert(1)" }] });
    strict_1.default.equal(blank.sections[0].photoUrl, "");
});
(0, node_test_1.test)("BUG-1402 an over-long field is reported with its path", () => {
    strict_1.default.equal((0, resumeSchema_1.oversizedField)({ sections: [{ fullName: "x".repeat(300_000) }] }), "content.sections[0].fullName");
    strict_1.default.equal((0, resumeSchema_1.oversizedField)({ sections: [{ fullName: "ok", photoUrl: "x".repeat(50_000) }] }), null);
    strict_1.default.match((0, resumes_1.tooLongError)({ content: { sections: [{ fullName: "x".repeat(10_001) }] } }) || "", /too long/);
    strict_1.default.equal((0, resumes_1.tooLongError)({ content: { sections: [{ fullName: "x".repeat(10_000) }] } }), null);
});
(0, node_test_1.test)("BUG-1408 auth emails have HTML, text, footer and an ignore line; links are escaped", () => {
    const mail = (0, emailTemplates_1.authEmail)({
        subject: "S", heading: "H", intro: "I", buttonLabel: "B", link: "https://x.test/verify-email?token=a&b=<c>",
        expiry: "E", ignoreLine: "If this wasn't you, ignore this email.",
    });
    strict_1.default.match(mail.html, /<a href="https:\/\/x\.test\/verify-email\?token=a&amp;b=&lt;c&gt;"/);
    strict_1.default.match(mail.text, /https:\/\/x\.test\/verify-email\?token=a&b=<c>/);
    strict_1.default.match(mail.html, /ignore this email/);
    strict_1.default.match(mail.text, /CVotter/);
    strict_1.default.doesNotMatch(mail.html, /<script/i);
});
(0, node_test_1.test)("mail errors log only code and responseCode", () => {
    const meta = (0, emailTemplates_1.mailErrorMeta)({ code: "EAUTH", responseCode: 535, message: "secret banner", response: "535 creds" });
    strict_1.default.deepEqual(meta, { code: "EAUTH", responseCode: 535 });
});
(0, node_test_1.test)("BUG-1402 an over-long header field is a 400 with its path, not truncated", async () => {
    const { oversizedHeaderField } = await Promise.resolve().then(() => __importStar(require("./resumeSchema")));
    const content = { sections: [{ type: "header", fullName: "A", title: "x", contact: { phone: "1".repeat(51), email: "a@b.co" } }] };
    strict_1.default.deepEqual(oversizedHeaderField(content), { path: "content.sections[0].contact.phone", max: 50 });
    content.sections[0].contact.phone = "123";
    content.sections[0].fullName = "N".repeat(201);
    strict_1.default.deepEqual(oversizedHeaderField(content), { path: "content.sections[0].fullName", max: 200 });
    content.sections[0].fullName = "Jane";
    strict_1.default.equal(oversizedHeaderField(content), null);
});
(0, node_test_1.test)("BUG-027 template sample text is blanked for export, real values stay", async () => {
    const { scrubSampleText } = await Promise.resolve().then(() => __importStar(require("./sampleText")));
    const out = scrubSampleText({ sections: [{ type: "projects", items: [{ id: "p1", name: "Flagship Project", description: "Real work I did" }, { name: "Bachelor of Science" }] }] });
    strict_1.default.equal(out.sections[0].type, "projects");
    strict_1.default.equal(out.sections[0].items[0].name, "");
    strict_1.default.equal(out.sections[0].items[0].id, "p1");
    strict_1.default.equal(out.sections[0].items[0].description, "Real work I did");
    strict_1.default.equal(out.sections[0].items[1].name, "Bachelor of Science");
});
