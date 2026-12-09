import { GoogleGenerativeAI } from "@google/generative-ai";
import type { AtsResult, ImproveSuggestion, ResumeDocument } from "../shared";
import { jobDescriptionRejection, keywordMatches } from "../ats/engine";
import { extractKeywords } from "../lib/keywords";
import { analyzeResume, filterValidSuggestions, rewriteFragment } from "./improveEngine";

/**
 * A3: current light models only (the 1.5 / 2.0 names are retired and just added slow 404s).
 * GEMINI_MODEL comes first; a model that answers 404 / "not found" is skipped for an hour.
 */
export const FALLBACK_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-2.5-flash-lite", "gemini-flash-lite-latest"];
const deadModels = new Map<string, number>();
const DEAD_MS = 60 * 60_000;

export function modelCandidates(): string[] {
  const preferred = (process.env.GEMINI_MODEL || "").trim();
  const now = Date.now();
  const list = [...new Set([preferred, ...FALLBACK_MODELS].filter(Boolean))];
  const alive = list.filter((m) => (deadModels.get(m) ?? 0) < now);
  return alive.length ? alive : list;
}

export function primaryModel(): string {
  return modelCandidates()[0];
}

function getGenAI() {
  const key = process.env.GEMINI_API_KEY;
  if (!key) return null;
  return new GoogleGenerativeAI(key);
}

export function geminiConfigured(): boolean {
  return Boolean(process.env.GEMINI_API_KEY);
}

type GenOptions = { timeoutMs?: number; maxModels?: number; temperature?: number };

function parseJsonText(text: string): unknown {
  const cleaned = text
    .trim()
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim();
  return JSON.parse(cleaned);
}

/** Never logs the prompt, the response body or the key; only the model name and a short reason. */
function failReason(err: unknown): string {
  const msg = err instanceof Error ? err.message : String(err);
  const status = /\[(\d{3})[^\]]*\]/.exec(msg)?.[1] ?? (/timed? ?out|abort/i.test(msg) ? "timeout" : "error");
  return status;
}

async function generateJson<T>(prompt: string, fallback: T, opts: GenOptions = {}): Promise<T> {
  const genAI = getGenAI();
  if (!genAI) return fallback;

  const fullPrompt = `${prompt}\n\nRespond with valid JSON only. No markdown fences.`;
  const models = modelCandidates().slice(0, opts.maxModels ?? 3);
  let last = "";

  for (const modelName of models) {
    try {
      const model = genAI.getGenerativeModel(
        {
          model: modelName,
          generationConfig: { responseMimeType: "application/json", ...(opts.temperature !== undefined ? { temperature: opts.temperature } : {}) },
        },
        { timeout: opts.timeoutMs ?? 20_000 }
      );
      const result = await model.generateContent(fullPrompt);
      return parseJsonText(result.response.text()) as T;
    } catch (err) {
      last = failReason(err);
      if (last === "404") deadModels.set(modelName, Date.now() + DEAD_MS);
      console.warn(`Gemini model ${modelName} failed (${last}), trying next…`);
      // A bad request will fail the same way on every model.
      if (last === "400") break;
    }
  }

  console.warn(`Gemini failed (${last || "no model"}), using local fallback`);
  return fallback;
}

/** A3: JSON from the light model with a hard overall deadline; null on any failure (caller falls back). */
export async function generateJsonOrNull(prompt: string, opts: GenOptions & { deadlineMs: number }): Promise<unknown | null> {
  if (!geminiConfigured()) return null;
  const miss = Symbol("miss");
  const result = await withTimeout<unknown>(generateJson<unknown>(prompt, miss, { ...opts, timeoutMs: Math.min(opts.timeoutMs ?? 15_000, opts.deadlineMs) }), opts.deadlineMs, miss);
  return result === miss ? null : result;
}

function resumePlainText(doc: ResumeDocument): string {
  return JSON.stringify(doc.content, null, 2);
}

/** Compare two texts ignoring case, spacing, quotes and punctuation (a "rewrite" that only moves a comma is no change). */
export function sameText(a: string, b: string): boolean {
  const n = (t: string) =>
    t
      .replace(/<[^>]+>/g, " ")
      .replace(/&nbsp;|&amp;/gi, " ")
      .toLowerCase()
      .replace(/[\u2018\u2019\u201c\u201d'"`.,;:!?()\[\]\-\u2013\u2014•*]/g, " ")
      .replace(/\s+/g, " ")
      .trim();
  return n(a) === n(b);
}

export type RewriteResult = { text: string; unchanged: boolean };

/**
 * Field rewrite (Make Shorter / Improve / Make Longer / Fix Grammar). For Improve and Grammar the model must either make
 * a real change or say none is needed; an answer that only repeats the original is reported as `unchanged`.
 */
export async function rewriteField(
  text: string,
  mode: "shorter" | "longer" | "improve" | "grammar" = "shorter",
  variant = 0
): Promise<RewriteResult> {
  const plain = text
    .replace(/<[^>]+>/g, " ")
    .replace(/&amp;/gi, "&")
    .replace(/\s+/g, " ")
    .trim();
  if (!plain) return { text, unchanged: true };

  const words = plain.split(/\s+/);
  const localFallback = () => rewriteFragment(plain, mode, variant);
  const filler = /\(e\.g\.\s*30%\s*faster recovery|\(e\.g\.\s*25%\s*improvement\)/i;

  const instruction =
    mode === "longer"
      ? "Make this one sentence longer without adding any number, percentage, or claim that is not in the original."
      : mode === "grammar"
        ? 'Fix grammar and spelling only. Do not add new claims. If there is nothing to fix, return {"text":"","noChange":true}.'
        : mode === "improve"
          ? 'Improve this resume line so it is clearly better: start with a strong action verb, put the result or impact first, cut filler words, keep every fact and number, and never invent anything. The result must be noticeably different from the original. If the line is already strong and no real improvement is possible, return {"text":"","noChange":true} instead of repeating it.'
          : "Rewrite this shorter. One sentence, 12 words or fewer. Keep numbers.";

  const ai = await generateJson<{ text?: string; noChange?: boolean }>(
    `${instruction}
Return JSON: {"text":"..."}

Original:
${plain}`,
    { text: localFallback() }
  );

  const canSayNone = mode === "improve" || mode === "grammar";
  if (canSayNone && ai?.noChange === true) return { text: plain, unchanged: true };
  let next = (ai?.text || "").trim();
  if (!next || filler.test(next) || /with a measured/i.test(next)) next = localFallback();
  if (mode === "longer") {
    const invented = next.match(/\d[\d,]*(?:\.\d+)?%?/g) || [];
    const known = new Set(plain.match(/\d[\d,]*(?:\.\d+)?%?/g) || []);
    if (invented.some((n) => !known.has(n))) next = localFallback();
  }
  if (mode === "shorter" && next.split(/\s+/).length >= words.length) next = localFallback();
  if (canSayNone && sameText(next, plain)) {
    const local = localFallback();
    if (local && !sameText(local, plain)) return { text: local, unchanged: false };
    return { text: plain, unchanged: true };
  }
  if (sameText(next, plain)) return { text: plain, unchanged: true };
  return { text: next, unchanged: false };
}

/** Back-compat: text only. */
export async function rewriteShorter(text: string, mode: "shorter" | "longer" | "improve" | "grammar" = "shorter", variant = 0): Promise<string> {
  return (await rewriteField(text, mode, variant)).text;
}

const ONLY_IF_TRUE = /only if (it.?s |it is |that.?s )?true|if (it.?s |it is )true for you/i;
export function onlyIfTrue(reason: string): string {
  const r = String(reason ?? "").trim();
  if (ONLY_IF_TRUE.test(r)) return r;
  const base = r ? r.replace(/[.!]+$/, "") + ". " : "";
  return `${base}Add it only if it is true for you.`.slice(0, 300);
}

export async function improveText(doc: ResumeDocument): Promise<ImproveSuggestion[]> {
  // Always start from local analysis tied to real resume text (never fake examples).
  const local = analyzeResume(doc);

  const ai = await generateJson<ImproveSuggestion[]>(
    `Improve this resume. Return a JSON array of suggestions. Each item MUST quote original text that appears verbatim in the resume.
Fields: id, category (spellcheck|wording|recommendation), severity (error|warning|info), original, suggestion, reason, sectionId (optional), locationLabel (optional).
Max 8 items. Prefer spelling fixes, stronger verbs, and quantified bullets.
Never invent facts. A recommendation that adds a tool, degree, certificate, employer or years of experience that the resume does not already show must say it is only for the candidate to add if it is true.

Resume:
${resumePlainText(doc)}`,
    []
  );

  // BUG-1858: model recommendations can name tools or degrees the person never mentioned. They are shown as advice
  // with an explicit "only if true" note and cannot be applied with one click.
  const validated = filterValidSuggestions(doc, Array.isArray(ai) ? ai : []).map((s) =>
    s.category === "recommendation" ? { ...s, adviceOnly: true, reason: onlyIfTrue(s.reason) } : s
  );
  const seen = new Set(local.map((s) => `${s.category}:${s.original.toLowerCase()}`));
  const merged = [...local];
  for (const s of validated) {
    const key = `${s.category}:${s.original.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    merged.push(s);
  }
  return merged.slice(0, 16);
}

export function jobDescriptionUsable(jd: string): boolean {
  return jobDescriptionRejection(jd) === null;
}

export async function atsCheck(doc: ResumeDocument, jobDescription: string): Promise<AtsResult> {
  const rejection = jobDescriptionRejection(jobDescription);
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
  const keywords = extractKeywords(jobDescription);
  const matched = keywords.filter((k) => keywordMatches(text, k));
  const missing = keywords.filter((k) => !keywordMatches(text, k));
  const score = keywords.length
    ? Math.round((matched.length / keywords.length) * 100)
    : 50;

  const fallback: AtsResult = {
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

  const ai = await generateJson<AtsResult>(
    `ATS-check this resume against the job description. Return JSON: {score, matchedKeywords, missingKeywords, suggestions:[{area,advice}], summary}\n\nJD:\n${jobDescription}\n\nResume:\n${resumePlainText(doc)}`,
    fallback
  );
  return {
    ...fallback,
    summary: ai?.summary || fallback.summary,
  };
}

export async function coverLetter(
  doc: ResumeDocument,
  jobDescription?: string
): Promise<string> {
  const header = doc.content.sections.find((s) => s.type === "header");
  const name = header && header.type === "header" ? header.fullName : "Candidate";
  const fallback = `Dear Hiring Manager,\n\nI am writing to express my interest in the role. As ${name}, I bring hands-on experience with cloud platforms, CI/CD, and reliable production operations.\n\n${
    jobDescription
      ? "I have reviewed the job description and aligned my recent achievements with your requirements.\n\n"
      : ""
  }I would welcome the opportunity to discuss how I can contribute to your team.\n\nSincerely,\n${name}`;

  const result = await generateJson<{ body: string }>(
    `Write a concise professional cover letter. Return JSON {body}.\nResume:\n${resumePlainText(doc)}\nJD:\n${jobDescription || "general"}`,
    { body: fallback }
  );
  return result.body;
}

/** Batch 2: AI cover letter body from a prepared prompt; null when Gemini is off or fails (caller uses the template). */
export async function coverLetterAi(prompt: string): Promise<string | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  const result = await generateJson<{ body?: string }>(prompt, { body: "" });
  return typeof result?.body === "string" && result.body.trim() ? result.body : null;
}

export async function tailorForJob(
  doc: ResumeDocument,
  jobDescription: string
): Promise<{ summary?: string; skillsAdvice?: string; experienceAdvice?: string }> {
  return generateJson(
    `Suggest tailored resume updates for this JD. Return JSON {summary, skillsAdvice, experienceAdvice}.\nJD:\n${jobDescription}\nResume:\n${resumePlainText(doc)}`,
    {
      summary:
        "Lead with cloud + CI/CD outcomes that match the JD, then list relevant stacks.",
      skillsAdvice: "Promote JD tools into the first skill category.",
      experienceAdvice: "Rewrite top bullets to mirror JD responsibilities with metrics.",
    }
  );
}

function withTimeout<T>(p: Promise<T>, ms: number, fallback: T): Promise<T> {
  return Promise.race([p, new Promise<T>((resolve) => setTimeout(() => resolve(fallback), ms))]);
}

/** Batch 3: "Fix with AI" text; null when Gemini is off, slow or fails (caller uses the rule rewrite). */
export async function atsRewriteAi(prompt: string): Promise<string | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  const result = await withTimeout(generateJson<{ text?: string }>(prompt, { text: "" }), 15_000, { text: "" });
  return typeof result?.text === "string" && result.text.trim() ? result.text : null;
}

/** Batch 3: extra skills / tools Gemini reads from a job description (validated against the JD text by the engine). */
export async function atsKeywordsAi(jobDescription: string): Promise<string[] | null> {
  if (!process.env.GEMINI_API_KEY) return null;
  const result = await withTimeout(
    generateJson<{ keywords?: unknown }>(
      `List up to 15 hard skills, tools and qualifications an ATS would filter on in this job description. Use the exact wording from the text. Return JSON {"keywords": string[]}.\nJD:\n${jobDescription.slice(0, 6000)}`,
      { keywords: [] }
    ),
    10_000,
    { keywords: [] }
  );
  const list = Array.isArray(result?.keywords) ? result.keywords.filter((k): k is string => typeof k === "string" && k.length > 1 && k.length < 40) : [];
  return list.length ? list.slice(0, 15) : null;
}
