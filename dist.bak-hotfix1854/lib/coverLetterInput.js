"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.coverLetterRegenerate = exports.coverLetterGenerate = exports.coverLetterUpdate = exports.coverLetterCreate = void 0;
exports.cleanTitle = cleanTitle;
exports.letterFileName = letterFileName;
const zod_1 = require("zod");
/** Cover letters are plain text: tags are stripped, length is capped (BUG-315). */
function plainText(max) {
    return zod_1.z
        .string()
        .max(max * 2)
        .transform((value) => value
        .replace(/<[^>]*>/g, "")
        .replace(/\r\n/g, "\n")
        .slice(0, max));
}
exports.coverLetterCreate = zod_1.z.object({
    title: plainText(120).optional(),
    body: plainText(10000).optional(),
    resumeId: zod_1.z.string().min(1).max(64).nullable().optional(),
});
exports.coverLetterUpdate = zod_1.z
    .object({
    title: plainText(120).optional(),
    body: plainText(10000).optional(),
    resumeId: zod_1.z.string().min(1).max(64).nullable().optional(),
    tone: zod_1.z.enum(["professional", "concise", "enthusiastic"]).optional(),
    targetRole: plainText(120).nullable().optional(),
    targetCompany: plainText(120).nullable().optional(),
})
    .refine((value) => Object.keys(value).length > 0, "Nothing to update");
function cleanTitle(raw) {
    return (raw || "").trim().slice(0, 120) || "Untitled Cover Letter";
}
function letterFileName(title) {
    return title.replace(/[^\w\s.-]/g, "").replace(/\s+/g, " ").trim().slice(0, 80) || "Cover Letter";
}
/** Batch 2: generate a letter from a resume (POST /cover-letters/generate). */
exports.coverLetterGenerate = zod_1.z.object({
    resumeId: zod_1.z.string().min(1).max(64),
    tone: zod_1.z.enum(["professional", "concise", "enthusiastic"]).optional(),
    targetRole: plainText(120).nullable().optional(),
    targetCompany: plainText(120).nullable().optional(),
    jobDescription: plainText(8000).nullable().optional(),
    /** Finalize the resume first (one-click "Finalize & Generate"). */
    finalize: zod_1.z.boolean().optional(),
});
exports.coverLetterRegenerate = zod_1.z.object({
    tone: zod_1.z.enum(["professional", "concise", "enthusiastic"]).optional(),
    targetRole: plainText(120).nullable().optional(),
    targetCompany: plainText(120).nullable().optional(),
    jobDescription: plainText(8000).nullable().optional(),
});
