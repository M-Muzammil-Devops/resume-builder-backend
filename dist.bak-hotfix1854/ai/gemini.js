"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FALLBACK_MODELS = void 0;
exports.modelCandidates = modelCandidates;
exports.primaryModel = primaryModel;
exports.geminiConfigured = geminiConfigured;
exports.generateJsonOrNull = generateJsonOrNull;
exports.rewriteShorter = rewriteShorter;
exports.improveText = improveText;
exports.jobDescriptionUsable = jobDescriptionUsable;
exports.atsCheck = atsCheck;
exports.coverLetter = coverLetter;
exports.coverLetterAi = coverLetterAi;
exports.tailorForJob = tailorForJob;
exports.atsRewriteAi = atsRewriteAi;
exports.atsKeywordsAi = atsKeywordsAi;
const generative_ai_1 = require("@google/generative-ai");
const engine_1 = require("../ats/engine");
const keywords_1 = require("../lib/keywords");
const improveEngine_1 = require("./improveEngine");
/**
 * A3: current light models only (the 1.5 / 2.0 names are retired and just added slow 404s).
 * GEMINI_MODEL comes first; a model that answers 404 / "not found" is skipped for an hour.
 */
exports.FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-flash-lite-latest"];
const deadModels = new Map();
const DEAD_MS = 60 * 60_000;
function modelCandidates() {
    const preferred = (process.env.GEMINI_MODEL || "").trim();
    const now = Date.now();
    const list = [...new Set([preferred, ...exports.FALLBACK_MODELS].filter(Boolean))];
    const alive = list.filter((m) => (deadModels.get(m) ?? 0) < now);
    return alive.length ? alive : list;
}
function primaryModel() {
    return modelCandidates()[0];
}
function getGenAI() {
    const key = process.env.GEMINI_API_KEY;
    if (!key)
        return null;
    return new generative_ai_1.GoogleGenerativeAI(key);
}
function geminiConfigured() {
    return Boolean(process.env.GEMINI_API_KEY);
}
function parseJsonText(text) {
    const cleaned = text
        .trim()
        .replace(/^```json\s*/i, "")
        .replace(/^```\s*/i, "")
        .replace(/```$/i, "")
        .trim();
    return JSON.parse(cleaned);
}
/** Never logs the prompt, the response body or the key; only the model name and a short reason. */
function failReason(err) {
    const msg = err instanceof Error ? err.message : String(err);
    const status = /\[(\d{3})[^\]]*\]/.exec(msg)?.[1] ?? (/timed? ?out|abort/i.test(msg) ? "timeout" : "error");
    return status;
}
async function generateJson(prompt, fallback, opts = {}) {
    const genAI = getGenAI();
    if (!genAI)
        return fallback;
    const fullPrompt = `${prompt}\n\nRespond with valid JSON only. No markdown fences.`;
    const models = modelCandidates().slice(0, opts.maxModels ?? 3);
    let last = "";
    for (const modelName of models) {
        try {
            const model = genAI.getGenerativeModel({
                model: modelName,
                generationConfig: { responseMimeType: "application/json", ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}) },
            }, { timeout: opts.timeoutMs ?? 20_000 });
            const result = await model.generateContent(fullPrompt);
            return parseJsonText(result.response.text());
        }
        catch (err) {
            last = failReason(err);
            if (last === "404")
                deadModels.set(modelName, Date.now() + DEAD_MS);
            console.warn(`Gemini model ${modelName} failed (${last}), trying next…`);
            // A bad request will fail the same way on every model.
            if (last === "400")
                break;
        }
    }
    console.warn(`Gemini failed (${last || "no model"}), using local fallback`);
    return fallback;
}
/** A3: JSON from the light model with a hard overall deadline; null on any failure (caller falls back). */
async function generateJsonOrNull(prompt, opts) {
    if (!geminiConfigured())
        return null;
    const miss = Symbol("miss");
    const result = await withTimeout(generateJson(prompt, miss, { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 15_000, opts.deadlineMs) }), opts.deadlineMs, miss);
    return result === miss ? null : result;
}
function resumePlainText(doc) {
    return JSON.stringify(doc.content, null, 2);
}
async function rewriteShorter(text, mode = "shorter", variant = 0) {
    const plain = text
        .replace(/<[^>]+>/g, " ")
        .replace(/&amp;/gi, "&")
        .replace(/\s+/g, " ")
        .trim();
    if (!plain)
        return text;
    const words = plain.split(/\s+/);
    const localFallback = () => (0, improveEngine_1.rewriteFragment)(plain, mode, variant);
    const filler = /\(e\.g\.\s*30%\s*faster recovery|\(e\.g\.\s*25%\s*improvement\)/i;
    const instruction = mode === "longer"
        ? "Make this one sentence longer without adding any number, percentage, or claim that is not in the original."
        : mode === "grammar"
            ? "Fix grammar and spelling only. Do not add new claims."
            : mode === "improve"
                ? "Rewrite as one resume bullet: start with a strong action verb and keep any numbers."
                : "Rewrite this shorter. One sentence, 12 words or fewer. Keep numbers.";
    const ai = await generateJson(`${instruction}
Return JSON: {"text":"..."}

Original:
${plain}`, { text: localFallback() });
    const next = (ai?.text || "").trim();
    if (!next || filler.test(next) || /with a measured/i.test(next))
        return localFallback();
    if (mode === "longer") {
        const invented = next.match(/\d[\d,]*(?:\.\d+)?%?/g) || [];
        const known = new Set(plain.match(/\d[\d,]*(?:\.\d+)?%?/g) || []);
        if (invented.some((n) => !known.has(n)))
            return localFallback();
    }
    if (mode === "shorter" && next.split(/\s+/).length >= words.length)
        return localFallback();
    if ((mode === "grammar" || mode === "improve") && next === plain)
        return localFallback();
    return next;
}
async function improveText(doc) {
    // Always start from local analysis tied to real resume text (never fake examples).
    const local = (0, improveEngine_1.analyzeResume)(doc);
    const ai = await generateJson(`Improve this resume. Return a JSON array of suggestions. Each item MUST quote original text that appears verbatim in the resume.
Fields: id, category (spellcheck|wording|recommendation), severity (error|warning|info), original, suggestion, reason, sectionId (optional), locationLabel (optional).
Max 8 items. Prefer spelling fixes, stronger verbs, and quantified bullets.

Resume:
${resumePlainText(doc)}`, []);
    const validated = (0, improveEngine_1.filterValidSuggestions)(doc, Array.isArray(ai) ? ai : []);
    const seen = new Set(local.map((s) => `${s.category}:${s.original.toLowerCase()}`));
    const merged = [...local];
    for (const s of validated) {
        const key = `${s.category}:${s.original.toLowerCase()}`;
        if (seen.has(key))
            continue;
        seen.add(key);
        merged.push(s);
    }
    return merged.slice(0, 16);
}
function jobDescriptionUsable(jd) {
    return (0, engine_1.jobDescriptionRejection)(jd) === null;
}
async function atsCheck(doc, jobDescription) {
    const rejection = (0, engine_1.jobDescriptionRejection)(jobDescription);
    if (rejection) {
        return {
            score: 0,
            matchedKeywords: [],
            missingKeywords: [],
            suggestions: [],
            summary: rejection,
            rejected: true,
        };
    }
    const text = resumePlainText(doc);
    const keywords = (0, keywords_1.extractKeywords)(jobDescription);
    const matched = keywords.filter((k) => (0, engine_1.keywordMatches)(text, k));
    const missing = keywords.filter((k) => !(0, engine_1.keywordMatches)(text, k));
    const score = keywords.length
        ? Math.round((matched.length / keywords.length) * 100)
        : 50;
    const fallback = {
        score,
        matchedKeywords: matched.slice(0, 20),
        missingKeywords: missing.slice(0, 20),
        suggestions: [
            {
                area: "Summary",
                advice: missing.slice(0, 5).length
                    ? `Mention: ${missing.slice(0, 5).join(", ")}`
                    : "Summary already covers key keywords.",
            },
            {
                area: "Experience",
                advice: "Mirror JD verbs (deploy, automate, scale) with metrics.",
            },
            {
                area: "Skills",
                advice: "Add missing tools from the JD into skill categories.",
            },
        ],
        summary: `Heuristic ATS score ${score}/100 based on keyword overlap.`,
    };
    const ai = await generateJson(`ATS-check this resume against the job description. Return JSON: {score, matchedKeywords, missingKeywords, suggestions:[{area,advice}], summary}\n\nJD:\n${jobDescription}\n\nResume:\n${resumePlainText(doc)}`, fallback);
    return {
        ...fallback,
        summary: ai?.summary || fallback.summary,
    };
}
async function coverLetter(doc, jobDescription) {
    const header = doc.content.sections.find((s) => s.type === "header");
    const name = header && header.type === "header" ? header.fullName : "Candidate";
    const fallback = `Dear Hiring Manager,\n\nI am writing to express my interest in the role. As ${name}, I bring hands-on experience with cloud platforms, CI/CD, and reliable production operations.\n\n${jobDescription
        ? "I have reviewed the job description and aligned my recent achievements with your requirements.\n\n"
        : ""}I would welcome the opportunity to discuss how I can contribute to your team.\n\nSincerely,\n${name}`;
    const result = await generateJson(`Write a concise professional cover letter. Return JSON {body}.\nResume:\n${resumePlainText(doc)}\nJD:\n${jobDescription || "general"}`, { body: fallback });
    return result.body;
}
/** Batch 2: AI cover letter body from a prepared prompt; null when Gemini is off or fails (caller uses the template). */
async function coverLetterAi(prompt) {
    if (!process.env.GEMINI_API_KEY)
        return null;
    const result = await generateJson(prompt, { body: "" });
    return typeof result?.body === "string" && result.body.trim() ? result.body : null;
}
async function tailorForJob(doc, jobDescription) {
    return generateJson(`Suggest tailored resume updates for this JD. Return JSON {summary, skillsAdvice, experienceAdvice}.\nJD:\n${jobDescription}\nResume:\n${resumePlainText(doc)}`, {
        summary: "Lead with cloud + CI/CD outcomes that match the JD, then list relevant stacks.",
        skillsAdvice: "Promote JD tools into the first skill category.",
        experienceAdvice: "Rewrite top bullets to mirror JD responsibilities with metrics.",
    });
}
function withTimeout(p, ms, fallback) {
    return Promise.race([p, new Promise((resolve) => setTimeout(() => resolve(fallback), ms))]);
}
/** Batch 3: "Fix with AI" text; null when Gemini is off, slow or fails (caller uses the rule rewrite). */
async function atsRewriteAi(prompt) {
    if (!process.env.GEMINI_API_KEY)
        return null;
    const result = await withTimeout(generateJson(prompt, { text: "" }), 15_000, { text: "" });
    return typeof result?.text === "string" && result.text.trim() ? result.text : null;
}
/** Batch 3: extra skills / tools Gemini reads from a job description (validated against the JD text by the engine). */
async function atsKeywordsAi(jobDescription) {
    if (!process.env.GEMINI_API_KEY)
        return null;
    const result = await withTimeout(generateJson(`List up to 15 hard skills, tools and qualifications an ATS would filter on in this job description. Use the exact wording from the text. Return JSON {"keywords": string[]}.\nJD:\n${jobDescription.slice(0, 6000)}`, { keywords: [] }), 10_000, { keywords: [] });
    const list = Array.isArray(result?.keywords) ? result.keywords.filter((k) => typeof k === "string" && k.length > 1 && k.length < 40) : [];
    return list.length ? list.slice(0, 15) : null;
}
