"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const safeLink_1 = require("./safeLink");
const resumeContent_1 = require("./resumeContent");
(0, node_test_1.default)("BUG-1102 href fields keep only http(s), mailto and tel", () => {
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("https://linkedin.com/in/x"), "https://linkedin.com/in/x");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("mailto:a@b.co"), "mailto:a@b.co");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("tel:+123456789"), "tel:+123456789");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("linkedin.com/in/x"), "https://linkedin.com/in/x");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("javascript:window.__xl=1"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)(" java\tscript:alert(1)"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("javascript&colon;alert(1)"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("data:text/html;base64,xx"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("vbscript:msgbox"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)("file:///etc/passwd"), "");
    strict_1.default.equal((0, safeLink_1.safeHrefValue)(42), "");
});
(0, node_test_1.default)("BUG-1102 link labels drop other schemes but keep plain text", () => {
    strict_1.default.equal((0, safeLink_1.safeLinkLabel)("javascript:alert(1)"), "");
    strict_1.default.equal((0, safeLink_1.safeLinkLabel)("linkedin.com/in/x"), "linkedin.com/in/x");
    strict_1.default.equal((0, safeLink_1.safeLinkLabel)("https://x.dev"), "https://x.dev");
    strict_1.default.equal((0, safeLink_1.safeLinkLabel)("localhost:3000/me"), "localhost:3000/me");
});
(0, node_test_1.default)("BUG-1102 stored resume never keeps a javascript: href", () => {
    const out = (0, resumeContent_1.storedResumeContent)({
        sections: [
            {
                type: "header",
                contact: {
                    linkedin: "My profile",
                    linkedinHref: "javascript:window.__xl=1",
                    extraLink: "",
                    extraLinkHref: "javascript:alert(1)",
                },
            },
            { type: "projects", items: [{ name: "P", link: "javascript:alert(1)", url: "data:x" }] },
        ],
    });
    strict_1.default.equal(out.sections[0].contact?.linkedinHref, "");
    strict_1.default.equal(out.sections[0].contact?.extraLinkHref, "");
    strict_1.default.equal(out.sections[1].items?.[0].link, "");
    // "url" is not a projects field, so BUG-1401 drops it entirely; either way no data: URL survives.
    strict_1.default.ok(!out.sections[1].items?.[0].url);
});
(0, node_test_1.default)("BUG-400 header link target follows typed URL text", () => {
    const out = (0, resumeContent_1.storedResumeContent)({
        sections: [{ type: "header", contact: { linkedin: "linkedin.com/in/QA-Test", linkedinHref: "https://linkedin.com" } }],
    });
    strict_1.default.equal(out.sections[0].contact.linkedinHref, "https://linkedin.com/in/QA-Test");
});
