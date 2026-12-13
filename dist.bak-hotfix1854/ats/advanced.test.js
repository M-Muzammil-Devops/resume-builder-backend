"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const advanced_1 = require("./advanced");
const keywordBank_1 = require("./keywordBank");
const rewrite_1 = require("./rewrite");
const advanced_fixture_1 = require("./advanced.fixture");
(0, node_test_1.default)("4 layers have the right maxima and the overall score is exactly their sum (0–100)", () => {
    for (const [content, jd] of [[advanced_fixture_1.STRONG_RESUME, advanced_fixture_1.DEVOPS_JD], [advanced_fixture_1.STRONG_RESUME, ""], [advanced_fixture_1.WEAK_RESUME, advanced_fixture_1.DEVOPS_JD], [advanced_fixture_1.WEAK_RESUME, ""], [{ sections: [] }, ""], [null, ""]]) {
        const r = (0, advanced_1.analyzeAdvancedAts)(content, { jobDescription: jd });
        strict_1.default.deepEqual(r.layers.map((l) => [l.id, l.max]), [["parseability", 25], ["keywords", 35], ["impact", 25], ["boards", 15]]);
        for (const l of r.layers) {
            strict_1.default.ok(Number.isInteger(l.score) && l.score >= 0 && l.score <= l.max, `${l.id} ${l.score}`);
        }
        strict_1.default.equal(r.score, r.layers.reduce((a, l) => a + l.score, 0));
        strict_1.default.ok(r.score >= 0 && r.score <= 100);
        strict_1.default.equal(r.version, 2);
    }
});
(0, node_test_1.default)("a strong, matching resume scores high; a weak one scores low with high-severity issues", () => {
    const good = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, { jobDescription: advanced_fixture_1.DEVOPS_JD });
    const bad = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.WEAK_RESUME, { jobDescription: advanced_fixture_1.DEVOPS_JD });
    strict_1.default.ok(good.score >= 80, `good ${good.score}`);
    strict_1.default.ok(bad.score < 40, `bad ${bad.score}`);
    strict_1.default.ok(["Excellent", "Good"].includes(good.grade));
    strict_1.default.equal(bad.grade, "Needs work");
    strict_1.default.ok(bad.issues.some((i) => i.severity === "high"));
    // Issues are sorted high -> medium -> low and use the documented shape.
    const rank = { high: 0, medium: 1, low: 2 };
    for (let i = 1; i < bad.issues.length; i++)
        strict_1.default.ok(rank[bad.issues[i - 1].severity] <= rank[bad.issues[i].severity]);
    for (const i of bad.issues) {
        strict_1.default.ok(["parseability", "keywords", "impact", "boards"].includes(i.layer));
        strict_1.default.ok(["header", "summary", "experience", "education", "skills", "projects", "general"].includes(i.section));
        strict_1.default.equal(typeof i.fixable, "boolean");
        strict_1.default.ok(i.id && i.title && i.detail);
        if (i.fixable)
            strict_1.default.ok(i.suggestedFix && i.suggestedFix.length > 5);
    }
});
(0, node_test_1.default)("parseability flags headings, contact, dates, empty sections and bullet-less roles", () => {
    const r = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.WEAK_RESUME, {});
    const ids = r.issues.map((i) => i.id);
    strict_1.default.ok(ids.includes("parse-heading-experience"), "non-standard 'My Journey'");
    strict_1.default.ok(ids.includes("parse-contact"));
    strict_1.default.ok(ids.includes("parse-missing-education"));
    strict_1.default.ok(ids.includes("parse-date-missing"));
    strict_1.default.ok(ids.some((x) => x.startsWith("parse-empty-")));
    strict_1.default.ok(ids.includes("parse-no-bullets-1"));
    strict_1.default.equal((0, advanced_1.dateFormat)("Jan 2022"), "Mon YYYY");
    strict_1.default.equal((0, advanced_1.dateFormat)("01/2020"), "MM/YYYY");
    strict_1.default.equal((0, advanced_1.dateFormat)("Present"), null);
    strict_1.default.equal((0, advanced_1.dateFormat)("Spring-ish"), "other");
});
(0, node_test_1.default)("JD keywords: required vs nice-to-have, synonyms (K8s ↔ Kubernetes) and CI/CD ≈ DevOps", () => {
    const terms = (0, advanced_1.jdKeywords)(advanced_fixture_1.DEVOPS_JD);
    const group = (t) => terms.find((x) => x.term === t)?.group;
    strict_1.default.equal(group("aws"), "required");
    strict_1.default.equal(group("kubernetes"), "required", "K8s in the JD is read as Kubernetes");
    strict_1.default.equal(group("terraform"), "required");
    strict_1.default.equal(group("golang"), "required", "'Go' as a proper noun is a skill");
    strict_1.default.equal(group("ansible"), "niceToHave");
    strict_1.default.equal(group("datadog"), "niceToHave");
    strict_1.default.ok(!terms.some((t) => t.term === "golang") || advanced_fixture_1.DEVOPS_JD.includes("Go "));
    const r = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, { jobDescription: advanced_fixture_1.DEVOPS_JD });
    strict_1.default.equal(r.keywords.mode, "jd");
    strict_1.default.ok(r.keywords.matched.includes("Kubernetes"));
    strict_1.default.ok(r.keywords.matched.includes("AWS"));
    strict_1.default.ok(r.keywords.missingNiceToHave.includes("Ansible"));
    strict_1.default.ok(r.keywords.missingNiceToHave.includes("Datadog"));
    strict_1.default.ok(r.keywords.skillCoverage > 60 && r.keywords.skillCoverage <= 100);
    // Synonym match: resume says ReactJS / JS / K8s, JD says React / JavaScript / Kubernetes.
    const syn = (0, advanced_1.analyzeAdvancedAts)({ sections: [{ type: "skills", id: "k", title: "Skills", categories: [{ id: "c", name: "", skills: ["ReactJS", "JS", "K8s", "DevOps"] }] }] }, { jobDescription: "Frontend engineer. Requirements: React, JavaScript, Kubernetes and CI/CD experience. Strong communication skills." });
    const kinds = Object.fromEntries(syn.keywords.matches.map((x) => [x.keyword, x.kind]));
    strict_1.default.equal(kinds.React, "synonym");
    strict_1.default.equal(kinds.JavaScript, "synonym");
    strict_1.default.equal(kinds.Kubernetes, "synonym");
    strict_1.default.equal(kinds["CI/CD"], "semantic");
    strict_1.default.ok(syn.keywords.semanticMatches.length >= 4);
    // "Go" at the start of a sentence / "go-to-market" is not the Go language.
    strict_1.default.ok(!(0, advanced_1.jdKeywords)("Go above and beyond for customers. You will own go-to-market for our SaaS product. Requirements: Salesforce").some((t) => t.term === "golang"));
    strict_1.default.equal((0, keywordBank_1.canonical)("k8s"), "kubernetes");
    strict_1.default.equal((0, keywordBank_1.canonical)("ReactJS"), "react");
    strict_1.default.equal((0, advanced_1.prettyKeyword)("ci/cd"), "CI/CD");
    strict_1.default.equal((0, keywordBank_1.stem)("managed"), (0, keywordBank_1.stem)("managing"));
});
(0, node_test_1.default)("without a JD the role benchmark is used (inferred from the headline or a target role)", () => {
    const r = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, {});
    strict_1.default.equal(r.keywords.mode, "role");
    strict_1.default.equal(r.keywords.benchmark, "DevOps / Cloud Engineer");
    strict_1.default.ok(r.keywords.total >= 8);
    const pm = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, { targetRole: "Product Manager" });
    strict_1.default.equal(pm.keywords.benchmark, "Product Manager");
    strict_1.default.ok(pm.layers[1].score < r.layers[1].score, "a DevOps resume matches a PM benchmark less");
});
(0, node_test_1.default)("impact layer counts metrics, strong verbs, weak phrases and repeated verbs", () => {
    const good = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, {});
    const bad = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.WEAK_RESUME, {});
    strict_1.default.ok(good.layers[2].score >= 22, `good impact ${good.layers[2].score}`);
    strict_1.default.ok(bad.layers[2].score <= 8, `bad impact ${bad.layers[2].score}`);
    strict_1.default.equal(bad.stats.weakBullets, 3);
    const weak = bad.issues.filter((i) => i.id.startsWith("impact-weak-"));
    strict_1.default.equal(weak.length, 3);
    strict_1.default.equal(weak[0].fieldPath, "items[0].bullets[0]");
    strict_1.default.equal(weak[0].itemIndex, 0);
    strict_1.default.equal(weak[0].sectionId, "e");
    strict_1.default.equal(weak[0].suggestedFix, "Managed the website, improving [key metric] by [X]%");
    const repeat = (0, advanced_1.analyzeAdvancedAts)({ sections: [{ type: "experience", id: "e", title: "Experience", items: [{ id: "1", title: "A", company: "B", startDate: "2020", endDate: "2021", bullets: ["Led 3 teams", "Led 4 launches", "Led 5 hires", "Led 9 audits"] }] }] }, {});
    strict_1.default.ok(repeat.issues.some((i) => i.id === "impact-repeat-led"));
});
(0, node_test_1.default)("all 5 job-board badges are returned with status, score and reason", () => {
    for (const content of [advanced_fixture_1.STRONG_RESUME, advanced_fixture_1.WEAK_RESUME]) {
        const r = (0, advanced_1.analyzeAdvancedAts)(content, { jobDescription: advanced_fixture_1.DEVOPS_JD });
        strict_1.default.deepEqual(r.boards.map((b) => b.board), ["indeed", "linkedin", "remoteok", "glassdoor", "monster"]);
        for (const b of r.boards) {
            strict_1.default.ok(["pass", "warn", "fail"].includes(b.status));
            strict_1.default.ok(b.score >= 0 && b.score <= 100);
            strict_1.default.ok(b.reason.length > 10);
            strict_1.default.equal(b.status, b.score >= 80 ? "pass" : b.score >= 55 ? "warn" : "fail");
        }
    }
    const good = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, { jobDescription: advanced_fixture_1.DEVOPS_JD });
    strict_1.default.ok(good.boards.every((b) => b.status === "pass"), JSON.stringify(good.boards));
    const bad = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.WEAK_RESUME, {});
    const by = Object.fromEntries(bad.boards.map((b) => [b.board, b]));
    strict_1.default.equal(by.monster.status, "fail", "no phone / email");
    strict_1.default.equal(by.glassdoor.status, "fail", "missing company and dates");
    strict_1.default.notEqual(by.indeed.status, "pass", "two columns + photo + bad headings");
    strict_1.default.notEqual(by.linkedin.status, "pass", "no headline");
    strict_1.default.equal(by.remoteok.status, "fail", "no tech stack or links");
    // Keyword stuffing is caught.
    const stuffed = (0, advanced_1.analyzeAdvancedAts)({ sections: [{ type: "summary", id: "s", title: "Summary", content: Array(12).fill("Python").join(" python ") }] }, {});
    strict_1.default.ok(stuffed.issues.some((i) => i.id === "board-stuffing"));
});
(0, node_test_1.default)("plain-text preview is the linear text an ATS extracts (headings, contact, roles, bullets, skills)", () => {
    const r = (0, advanced_1.analyzeAdvancedAts)(advanced_fixture_1.STRONG_RESUME, {});
    const lines = r.plainTextPreview.split("\n");
    strict_1.default.equal(lines[0], "SARA MALIK");
    strict_1.default.equal(lines[1], "Senior DevOps Engineer");
    strict_1.default.match(lines[2], /^Email: sara@example\.com \| Phone: \+92 300 1234567 \| Location: Lahore, Pakistan \| LinkedIn: linkedin\.com\/in\/sara \| GitHub: github\.com\/sara$/);
    for (const h of ["SUMMARY", "EXPERIENCE", "EDUCATION", "SKILLS"])
        strict_1.default.ok(lines.includes(h), h);
    strict_1.default.ok(lines.includes("Senior DevOps Engineer — Acme Cloud | Remote | Jan 2022 – Present"));
    strict_1.default.ok(lines.includes("• Migrated 40 microservices to K8s on EKS with Helm, saving $120k per year"), "HTML stripped");
    strict_1.default.ok(lines.includes("Cloud: AWS, Kubernetes, Terraform, Docker, Helm"));
    strict_1.default.ok(r.plainTextPreview.indexOf("SUMMARY") < r.plainTextPreview.indexOf("EXPERIENCE"));
    strict_1.default.ok(!/<|&nbsp;|data:image/.test(r.plainTextPreview));
});
(0, node_test_1.default)("deterministic rewrite: weak phrase -> action verb, metric placeholder, never empty", () => {
    strict_1.default.equal((0, advanced_1.strengthenBullet)("Responsible for managing a team of 5 engineers"), "Managed a team of 5 engineers");
    strict_1.default.equal((0, advanced_1.strengthenBullet)("Helped with onboarding new customers"), "Onboarded new customers, improving [key metric] by [X]%");
    strict_1.default.equal((0, advanced_1.strengthenBullet)("Was responsible for building dashboards."), "Built dashboards, improving [key metric] by [X]%");
    strict_1.default.equal((0, advanced_1.strengthenBullet)("Worked on the billing system"), "Delivered the billing system, improving [key metric] by [X]%");
    strict_1.default.equal((0, advanced_1.strengthenBullet)("Duties included reconciling accounts"), "Reconciled accounts, improving [key metric] by [X]%");
    strict_1.default.equal((0, keywordBank_1.gerundToPast)("supplying"), "supplied");
    const s = (0, advanced_1.strengthenSummary)("I am a hard-working team player with experience in sales.", { keywords: ["Salesforce"] });
    strict_1.default.doesNotMatch(s, /hard-working|team player|I am/i);
    strict_1.default.match(s, /Skilled in Salesforce\./);
    for (const text of ["x", "   ", "Helped"]) {
        const out = (0, rewrite_1.ruleRewrite)({ section: "experience", text });
        strict_1.default.ok(out.text.trim().length > 0);
    }
    strict_1.default.equal((0, rewrite_1.usableRewrite)("abc", "As an AI language model I cannot"), null);
    strict_1.default.equal((0, rewrite_1.usableRewrite)("abc", ""), null);
});
(0, node_test_1.default)("rewrite uses AI when it returns clean text, and falls back when AI fails or returns junk", async () => {
    const ai = await (0, rewrite_1.rewriteForAts)({ section: "experience", text: "Worked on the billing system" }, async () => "Rebuilt the billing system, cutting invoice errors by [X%]");
    strict_1.default.equal(ai.source, "ai");
    strict_1.default.equal(ai.text, "Rebuilt the billing system, cutting invoice errors by [X%]");
    const junk = await (0, rewrite_1.rewriteForAts)({ section: "experience", text: "Worked on the billing system" }, async () => "Here is a better version: ...");
    strict_1.default.equal(junk.source, "rule");
    const boom = await (0, rewrite_1.rewriteForAts)({ section: "experience", text: "Worked on the billing system" }, async () => {
        throw new Error("quota");
    });
    strict_1.default.equal(boom.source, "rule");
    strict_1.default.equal(boom.text, "Delivered the billing system, improving [key metric] by [X]%");
    const sum = await (0, rewrite_1.rewriteForAts)({ section: "summary", text: "I am a passionate developer.", jobDescription: advanced_fixture_1.DEVOPS_JD }, null);
    strict_1.default.match(sum.text, /Skilled in /);
    strict_1.default.ok(sum.changes.length > 0);
});
