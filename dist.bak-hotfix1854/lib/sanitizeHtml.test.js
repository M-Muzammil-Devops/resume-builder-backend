"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const sanitizeHtml_1 = require("./sanitizeHtml");
(0, node_test_1.default)("strips event handlers and disallowed tags", () => {
    const img = (0, sanitizeHtml_1.sanitizeHtml)('<img src=x onerror=window.__x7=1>');
    const svg = (0, sanitizeHtml_1.sanitizeHtml)('<svg onload=window.__x8=1></svg>');
    strict_1.default.equal(img.includes("onerror"), false);
    strict_1.default.equal(img.includes("<img"), false);
    strict_1.default.equal(svg.includes("onload"), false);
    strict_1.default.equal(svg.includes("<svg"), false);
});
(0, node_test_1.default)("keeps safe formatting and http links only", () => {
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)("<b>bold</b> <i>x</i>"), "<b>bold</b> <i>x</i>");
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)('<a href="javascript:alert(1)">x</a>'), "<a>x</a>");
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)('<a href="https://example.com/in/me">me</a>'), '<a href="https://example.com/in/me">me</a>');
});
(0, node_test_1.default)("trims a trailing br from edited text", () => {
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)("QA restored.<br>"), "QA restored.");
});
(0, node_test_1.default)("walks nested resume content", () => {
    const clean = (0, sanitizeHtml_1.sanitizeValue)({
        sections: [{ contact: { fullName: '<img src=x onerror=alert(1)>' } }],
    });
    strict_1.default.equal(clean.sections[0].contact.fullName.includes("onerror"), false);
});
const XSS_CASES = [
    "<img src=x onerror=window.__x7=1>",
    "<svg onload=window.__x8=1>",
    "<svg><script>window.__x9=1</script></svg>",
    "<img src=x onerror=window.__x7=1",
    "<img src=x onerror=window.__x7=1//",
    '<b title=">" onmouseover="window.__x7=1">x</b>',
    '<a href="java&#x0A;script:alert(1)">x</a>',
    '<a href="javascript&colon;alert(1)">x</a>',
    "<a href=' javascript:alert(1)'>x</a>",
    '<a href="https://ok.example/x" onclick="window.__x7=1">x</a>',
    "<!--<img src=x onerror=window.__x7=1>",
    "<iframe srcdoc='<script>window.__x7=1</script>'></iframe>",
    "<<img src=x onerror=window.__x7=1>>",
    "<math><mi xlink:href=javascript:alert(1)>x</mi></math>",
];
(0, node_test_1.default)("BUG-402 sanitised output never contains a live tag other than the allow-list", () => {
    for (const input of XSS_CASES) {
        const out = (0, sanitizeHtml_1.sanitizeHtml)(input);
        const tags = out.match(/<[a-zA-Z/!?][^>]*>/g) || [];
        for (const tag of tags) {
            strict_1.default.match(tag, /^<\/?(b|i|u|br|ul|ol|li|a)>$|^<a href="(https?:|mailto:)[^"]*">$/, `${input} -> ${out}`);
        }
        strict_1.default.equal(/on\w+\s*=/i.test(out.replace(/&lt;[^&]*/g, "")), false, `${input} -> ${out}`);
        // An unterminated tag followed by more markup must stay inert text.
        const joined = (0, sanitizeHtml_1.sanitizeHtml)(input + "<b>after</b>");
        strict_1.default.equal(/<(img|svg|script|iframe|math)/i.test(joined), false, `${input} -> ${joined}`);
    }
});
(0, node_test_1.default)("BUG-402 plain comparisons stay as typed; broken tags are escaped", () => {
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)("a < b and c > d"), "a < b and c > d");
    strict_1.default.equal((0, sanitizeHtml_1.sanitizeHtml)("<img src=x onerror=1"), "&lt;img src=x onerror=1");
});
