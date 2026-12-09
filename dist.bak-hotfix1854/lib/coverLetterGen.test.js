"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const coverLetterGen_1 = require("./coverLetterGen");
const coverLetterGen_fixture_1 = require("./coverLetterGen.fixture");
(0, node_test_1.default)("letterFacts reads name, headline, contact, roles, numbered achievements and skills", () => {
    const f = (0, coverLetterGen_1.letterFacts)(coverLetterGen_fixture_1.RESUME_CONTENT, "Account Name", "acct@example.com");
    strict_1.default.equal(f.name, "Sara Malik");
    strict_1.default.equal(f.headline, "Senior DevOps Engineer");
    strict_1.default.equal(f.email, "sara@example.com");
    strict_1.default.equal(f.roles[0].company, "Acme Cloud");
    strict_1.default.match(f.achievements[0], /60%/);
    strict_1.default.ok(f.skills.includes("Kubernetes"));
});
(0, node_test_1.default)("letterFacts falls back to the account name and email for an empty resume", () => {
    const f = (0, coverLetterGen_1.letterFacts)({ sections: [] }, "Ali Raza", "ali@example.com");
    strict_1.default.equal(f.name, "Ali Raza");
    strict_1.default.equal(f.email, "ali@example.com");
    strict_1.default.ok((0, coverLetterGen_1.templateLetter)(f, { tone: "professional" }).length > 100);
    const none = (0, coverLetterGen_1.letterFacts)(null);
    strict_1.default.ok((0, coverLetterGen_1.templateLetter)(none, { tone: "concise" }).startsWith("Dear Hiring Manager,"));
});
(0, node_test_1.default)("template letter uses real facts, target company and each tone", () => {
    const f = (0, coverLetterGen_1.letterFacts)(coverLetterGen_fixture_1.RESUME_CONTENT);
    const pro = (0, coverLetterGen_1.templateLetter)(f, { tone: "professional", targetCompany: "Stripe", targetRole: "Platform Engineer", jobDescription: "We need Terraform and AWS" });
    strict_1.default.match(pro, /^Dear Stripe Hiring Team,/);
    strict_1.default.match(pro, /Platform Engineer role at Stripe/);
    strict_1.default.match(pro, /Acme Cloud/);
    strict_1.default.match(pro, /60%/);
    strict_1.default.match(pro, /Terraform/);
    strict_1.default.match(pro, /Sincerely,\nSara Malik$/);
    const concise = (0, coverLetterGen_1.templateLetter)(f, { tone: "concise" });
    strict_1.default.ok(concise.length < pro.length);
    strict_1.default.match(concise, /Best regards,/);
    strict_1.default.match((0, coverLetterGen_1.templateLetter)(f, { tone: "enthusiastic" }), /excited/);
    strict_1.default.equal((0, coverLetterGen_1.parseTone)("CONCISE"), "concise");
    strict_1.default.equal((0, coverLetterGen_1.parseTone)("weird"), "professional");
});
(0, node_test_1.default)("generation falls back to the template when AI is off, throws or returns junk", async () => {
    const f = (0, coverLetterGen_1.letterFacts)(coverLetterGen_fixture_1.RESUME_CONTENT);
    const opts = { tone: "professional" };
    strict_1.default.equal((await (0, coverLetterGen_1.generateLetterBody)(f, opts)).source, "template");
    const thrown = await (0, coverLetterGen_1.generateLetterBody)(f, opts, async () => {
        throw new Error("429 rate limited");
    });
    strict_1.default.equal(thrown.source, "template");
    strict_1.default.ok(thrown.body.length > 200);
    strict_1.default.equal((await (0, coverLetterGen_1.generateLetterBody)(f, opts, async () => "too short")).source, "template");
    const good = "Dear Hiring Manager,\n\n" + "I bring real results. ".repeat(20) + "\n\nSincerely,\nSara";
    const ai = await (0, coverLetterGen_1.generateLetterBody)(f, opts, async () => good);
    strict_1.default.equal(ai.source, "ai");
    strict_1.default.equal((0, coverLetterGen_1.usableAiBody)("<b>x</b>"), null);
});
(0, node_test_1.default)("letter HTML escapes user text", () => {
    const f = (0, coverLetterGen_1.letterFacts)(coverLetterGen_fixture_1.RESUME_CONTENT);
    const html = (0, coverLetterGen_1.letterHtml)({ title: "T", body: "Dear <script>alert(1)</script>\n\nBye", facts: f, targetCompany: "A&B" });
    strict_1.default.ok(!html.includes("<script>alert"));
    strict_1.default.ok(html.includes("&lt;script&gt;"));
    strict_1.default.ok(html.includes("A&amp;B Hiring Team"));
    strict_1.default.equal((0, coverLetterGen_1.escapeHtml)(`"'&`), "&quot;&#39;&amp;");
});
(0, node_test_1.default)("DOCX is a real Word file and TXT keeps the letterhead", async () => {
    const f = (0, coverLetterGen_1.letterFacts)(coverLetterGen_fixture_1.RESUME_CONTENT);
    const buf = await (0, coverLetterGen_1.letterDocx)({ title: "Cover", body: "Dear Team,\n\nHello there.\n\nSincerely,\nSara Malik", facts: f, targetRole: "SRE" });
    strict_1.default.equal(buf.subarray(0, 2).toString(), "PK");
    const txt = (0, coverLetterGen_1.letterText)({ title: "Cover", body: "Dear Team,", facts: f });
    strict_1.default.match(txt, /^Sara Malik\nSenior DevOps Engineer/);
});
(0, node_test_1.default)("stableJson ignores key order", () => {
    strict_1.default.equal((0, coverLetterGen_1.stableJson)({ b: 1, a: [{ y: 2, x: 1 }] }), (0, coverLetterGen_1.stableJson)({ a: [{ x: 1, y: 2 }], b: 1 }));
    strict_1.default.notEqual((0, coverLetterGen_1.stableJson)({ a: 1 }), (0, coverLetterGen_1.stableJson)({ a: 2 }));
});
(0, node_test_1.default)("values with trailing dots and piped headlines read cleanly", () => {
    const f = (0, coverLetterGen_1.letterFacts)({
        sections: [
            { type: "header", id: "h", fullName: "Maya Collins.", title: "Senior Product Manager | Strategy | B2B SaaS.", contact: {} },
            { type: "summary", id: "s", title: "S", content: "Led products for 20K+ customers.." },
            { type: "skills", id: "k", title: "K", categories: [{ id: "c", name: "x", skills: ["Roadmapping.", "OKRs."] }] },
        ],
    });
    const body = (0, coverLetterGen_1.templateLetter)(f, { tone: "professional" });
    strict_1.default.match(body, /the Senior Product Manager role\./);
    strict_1.default.match(body, /Roadmapping and OKRs,/);
    strict_1.default.ok(!/\.\./.test(body), body);
    strict_1.default.match(body, /Sincerely,\nMaya Collins$/);
});
(0, node_test_1.default)("a resume with no usable facts still gets a complete letter (no invented details)", () => {
    const facts = (0, coverLetterGen_1.letterFacts)({ sections: [] }, "Ayesha Khan", "ayesha@example.com");
    for (const tone of ["professional", "concise", "enthusiastic"]) {
        const body = (0, coverLetterGen_1.templateLetter)(facts, { tone, targetRole: "Platform Engineer", targetCompany: "Stripe", jobDescription: "We need Kubernetes, Terraform and observability skills." });
        strict_1.default.ok(body.split(/\n\n/).length >= 4, `${tone}: has paragraphs`);
        strict_1.default.match(body, /^Dear Stripe Hiring Team,/);
        strict_1.default.match(body, /Platform Engineer role at Stripe/);
        strict_1.default.match(body, /Ayesha Khan$/);
        strict_1.default.doesNotMatch(body, /\d+%/, "no invented numbers");
    }
});
