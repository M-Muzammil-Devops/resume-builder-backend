"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.letterOptions = letterOptions;
exports.generateAndSaveLetter = generateAndSaveLetter;
const coverLetterGen_1 = require("./coverLetterGen");
function clip(v, max) {
    const t = (0, coverLetterGen_1.plain)(v ?? "").slice(0, max);
    return t || null;
}
function letterOptions(input) {
    return {
        tone: (0, coverLetterGen_1.parseTone)(input.tone),
        targetRole: clip(input.targetRole, 120),
        targetCompany: clip(input.targetCompany, 120),
        jobDescription: input.jobDescription ? String(input.jobDescription).replace(/<[^>]*>/g, "").slice(0, 8000).trim() || null : null,
    };
}
/** Creates or refreshes the cover letter linked to a resume (one letter per resume). */
async function generateAndSaveLetter(db, ai, args) {
    const user = await db.user.findUnique({ where: { id: args.userId }, select: { name: true, email: true } });
    const opts = letterOptions(args.input);
    const facts = (0, coverLetterGen_1.letterFacts)(args.resume.content, user?.name, user?.email);
    const { body, source } = await (0, coverLetterGen_1.generateLetterBody)(facts, opts, ai ?? undefined);
    const data = {
        body,
        tone: opts.tone,
        targetRole: opts.targetRole ?? null,
        targetCompany: opts.targetCompany ?? null,
        jobDescription: opts.jobDescription ?? null,
        source,
        generatedAt: new Date(),
        resumeUpdatedAfter: false,
    };
    const existing = await db.coverLetter.findUnique({ where: { resumeId: args.resume.id } });
    const title = (0, coverLetterGen_1.letterTitle)(facts, opts, args.resume.title);
    // Keep a title the user wrote; refresh our auto title so it follows the new role / company.
    const autoTitle = (t) => t.startsWith("Cover Letter \u2014 ") || t === "Untitled Cover Letter" || !t.trim();
    const letter = existing
        ? await db.coverLetter.update({ where: { id: existing.id }, data: autoTitle(existing.title) ? { ...data, title } : data })
        : await db.coverLetter.create({
            data: { ...data, userId: args.userId, resumeId: args.resume.id, title },
        });
    return { letter, source };
}
