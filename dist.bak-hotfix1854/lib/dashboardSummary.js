"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.starterTexts = starterTexts;
exports.resumeReadiness = resumeReadiness;
exports.profileSteps = profileSteps;
exports.startOfNextUtcMonth = startOfNextUtcMonth;
/**
 * User Dashboard v2: honest, deterministic numbers computed from the user's own data.
 * Pure functions only (no DB), so they are unit-tested in dashboardSummary.test.ts.
 */
const sampleText_1 = require("./sampleText");
const sampleMarks_1 = require("../shared/sampleMarks");
const templateStarter_1 = require("../shared/templateStarter");
const CORE = new Set(["header", "summary", "experience", "education", "skills"]);
const text = (v) => (typeof v === "string" ? v.replace(/<[^>]*>/g, " ").replace(/\s+/g, " ").trim() : "");
const list = (v) => (Array.isArray(v) ? v.filter((x) => x && typeof x === "object") : []);
function sectionsOf(content) {
    if (!content || typeof content !== "object")
        return [];
    return list(content.sections);
}
const starterCache = new Map();
/**
 * Starter text of a landing template ("tmpl-landing-<id>"): those templates open with role-specific
 * example text that is not sample-marked, so text still equal to it is treated as not written yet.
 */
function starterTexts(templateId) {
    const id = (templateId || "").replace(/^tmpl-landing-/, "");
    if (!id || !templateStarter_1.LANDING_PRESETS[id])
        return undefined;
    let set = starterCache.get(id);
    if (!set) {
        set = new Set();
        const walk = (v, scope) => {
            if (typeof v === "string") {
                const t = text(v);
                if (t.length >= 2)
                    set.add(`${scope}\u0000${t}`);
            }
            else if (Array.isArray(v))
                v.forEach((x) => walk(x, scope));
            else if (v && typeof v === "object")
                for (const [k, x] of Object.entries(v))
                    walk(x, scopeOf(scope, k));
        };
        try {
            for (const section of (0, templateStarter_1.buildTemplateContent)(id).sections)
                walk(section, String(section.type));
        }
        catch {
            /* unknown preset: nothing to compare against */
        }
        starterCache.set(id, set);
    }
    return set;
}
/** A text is compared only with starter text of the same section type and field (header title ≠ job title). */
function scopeOf(scope, key) {
    return scope.includes("/") ? `${scope.split("/")[0]}/${key}` : `${scope}/${key}`;
}
function blankStarter(v, starter, scope) {
    if (typeof v === "string")
        return starter.has(`${scope}\u0000${text(v)}`) ? "" : v;
    if (Array.isArray(v))
        return v.map((x) => blankStarter(x, starter, scope));
    if (v && typeof v === "object") {
        const out = {};
        for (const [k, x] of Object.entries(v))
            out[k] = k === "id" || k === "type" ? x : blankStarter(x, starter, scopeOf(scope, k));
        return out;
    }
    return v;
}
function blankStarterContent(content, starter) {
    if (!content || typeof content !== "object")
        return content;
    return { ...content, sections: sectionsOf(content).map((s) => blankStarter(s, starter, String(s.type))) };
}
/**
 * Resume readiness score (0–100). Only text the user wrote counts: untouched sample text is removed
 * first (same scrub as exports) and, when given, landing-template starter text too, so a fresh
 * template scores low.
 */
function resumeReadiness(content, starter) {
    const scrubbed = (0, sampleText_1.scrubSampleText)(content);
    const sections = sectionsOf(starter && starter.size ? blankStarterContent(scrubbed, starter) : scrubbed);
    const byType = (t) => sections.filter((s) => s.type === t);
    const header = byType("header")[0] ?? {};
    const contact = (header.contact && typeof header.contact === "object" ? header.contact : {});
    const summary = byType("summary").map((s) => text(s.content)).join(" ");
    const jobs = byType("experience").flatMap((s) => list(s.items));
    const realJobs = jobs.filter((j) => text(j.title) || text(j.company));
    const bullets = jobs.flatMap((j) => (Array.isArray(j.bullets) ? j.bullets.map(text) : [])).filter(Boolean).length
        + jobs.filter((j) => text(j.description).length >= 40).length;
    const schools = byType("education").flatMap((s) => list(s.items)).filter((e) => text(e.degree) || text(e.school));
    const skills = byType("skills")
        .flatMap((s) => list(s.categories))
        .flatMap((c) => (Array.isArray(c.skills) ? c.skills.map(text) : []))
        .filter(Boolean).length;
    // scrubSampleText already dropped sections with no text of their own.
    const extras = sections.filter((s) => !CORE.has(String(s.type)) && !(0, sampleMarks_1.isEmptySection)(s)).length;
    const checks = [
        { key: "name", label: "Name and job title", done: Boolean(text(header.fullName) && text(header.title)), points: 15 },
        { key: "contact", label: "Email and phone", done: Boolean(text(contact.email) && text(contact.phone)), points: 10 },
        { key: "summary", label: "Summary", done: summary.length >= 40, points: 15 },
        { key: "experience", label: "Experience", done: realJobs.length >= 1, points: 15 },
        { key: "bullets", label: "Achievements in experience", done: bullets >= 3, points: 10 },
        { key: "education", label: "Education", done: schools.length >= 1, points: 10 },
        { key: "skills", label: "Skills (5+)", done: skills >= 5, points: 15 },
        { key: "extra", label: "Extra section (projects, languages…)", done: extras >= 1, points: 10 },
    ];
    const score = checks.reduce((sum, c) => sum + (c.done ? c.points : 0), 0);
    return { score, checks, headline: text(header.title).slice(0, 80) || null };
}
/** Account profile checklist shown in the welcome card (percentage = done / total). */
function profileSteps(input) {
    const steps = [
        { key: "account", label: "Account created", done: true },
        { key: "profile", label: "Profile basics", done: Boolean(input.name?.trim()) && Boolean(input.location?.trim()) },
        { key: "verified", label: "Email verified", done: input.emailVerified },
        { key: "resume", label: "First resume", done: input.resumeCount > 0 },
        { key: "strong", label: "Resume 80%+ ready", done: input.bestScore >= 80 },
        { key: "pdf", label: "First PDF export", done: input.pdfExportsEver > 0 },
    ];
    const pct = Math.round((steps.filter((s) => s.done).length / steps.length) * 100);
    return { pct, steps };
}
function startOfNextUtcMonth(now = new Date()) {
    return new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
}
