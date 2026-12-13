"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.coverLetterRoutes = coverLetterRoutes;
const prisma_1 = require("../prisma");
const exportFormats_1 = require("../lib/exportFormats");
const coverLetterInput_1 = require("../lib/coverLetterInput");
const httpErrors_1 = require("../lib/httpErrors");
const gemini_1 = require("../ai/gemini");
const coverLetterGen_1 = require("../lib/coverLetterGen");
const coverLetterService_1 = require("../lib/coverLetterService");
const letterPdf_1 = require("../lib/letterPdf");
const RESUME_BRIEF = { id: true, title: true, isComplete: true, updatedAt: true };
function pageSizeOf(design) {
    return design && typeof design === "object" && design.pageSize === "US Letter" ? "US Letter" : "A4";
}
/** BUG-315 + Batch 2: create, generate from a finalized resume, edit, delete and download cover letters. */
async function coverLetterRoutes(app, opts = {}) {
    const db = (opts.db ?? prisma_1.prisma);
    const renderPdf = opts.pdf ?? letterPdf_1.pdfFromHtml;
    const ai = opts.ai === undefined ? gemini_1.coverLetterAi : opts.ai;
    async function ownResume(userId, resumeId) {
        if (!resumeId)
            return true;
        const row = await db.resume.findFirst({ where: { id: resumeId, userId }, select: { id: true } });
        return Boolean(row);
    }
    app.post("/cover-letters", { preHandler: [app.authenticate] }, async (request, reply) => {
        const parsed = coverLetterInput_1.coverLetterCreate.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const { title, body, resumeId } = parsed.data;
        if (!(await ownResume(request.user.userId, resumeId)))
            return reply.code(404).send({ error: "Resume not found" });
        if (resumeId) {
            const taken = await db.coverLetter.findUnique({ where: { resumeId }, select: { id: true } });
            if (taken)
                return reply.code(409).send({ error: "That resume already has a cover letter" });
        }
        const letter = await db.coverLetter.create({
            data: {
                userId: request.user.userId,
                resumeId: resumeId || null,
                title: (0, coverLetterInput_1.cleanTitle)(title),
                body: body ?? "",
            },
        });
        return reply.code(201).send({ coverLetter: letter });
    });
    /** Batch 2: build (or rebuild) the letter for a finalized resume. `finalize: true` finalizes it first. */
    app.post("/cover-letters/generate", { preHandler: [app.authenticate] }, async (request, reply) => {
        const parsed = coverLetterInput_1.coverLetterGenerate.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const input = parsed.data;
        const userId = request.user.userId;
        const resume = await db.resume.findFirst({
            where: { id: input.resumeId, userId },
            select: { id: true, title: true, content: true, isComplete: true },
        });
        if (!resume)
            return reply.code(404).send({ error: "Resume not found" });
        if (!resume.isComplete) {
            if (!input.finalize) {
                return reply.code(409).send({
                    error: "Finalize this resume first",
                    code: "RESUME_NOT_FINALIZED",
                    message: "Cover letters are written from a finalized resume. Finalize it, then generate.",
                });
            }
            await db.resume.update({ where: { id: resume.id }, data: { isComplete: true } });
        }
        const { letter, source } = await (0, coverLetterService_1.generateAndSaveLetter)(db, ai, { userId, resume, input });
        return reply.code(201).send({ coverLetter: letter, source, resume: { id: resume.id, isComplete: true } });
    });
    app.post("/cover-letters/:id/regenerate", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const parsed = coverLetterInput_1.coverLetterRegenerate.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const userId = request.user.userId;
        const existing = await db.coverLetter.findFirst({ where: { id, userId } });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        if (!existing.resumeId) {
            return reply.code(409).send({ error: "Link a resume first", code: "NO_RESUME", message: "This letter is not linked to a resume." });
        }
        const resume = await db.resume.findFirst({
            where: { id: existing.resumeId, userId },
            select: { id: true, title: true, content: true, isComplete: true },
        });
        if (!resume)
            return reply.code(404).send({ error: "Resume not found" });
        const body = parsed.data;
        const { letter, source } = await (0, coverLetterService_1.generateAndSaveLetter)(db, ai, {
            userId,
            resume,
            input: {
                tone: body.tone ?? existing.tone,
                targetRole: body.targetRole === undefined ? existing.targetRole : body.targetRole,
                targetCompany: body.targetCompany === undefined ? existing.targetCompany : body.targetCompany,
                jobDescription: body.jobDescription === undefined ? existing.jobDescription : body.jobDescription,
            },
        });
        return { coverLetter: letter, source };
    });
    app.get("/cover-letters/:id", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const letter = await db.coverLetter.findFirst({
            where: { id, userId: request.user.userId },
            include: { resume: { select: RESUME_BRIEF } },
        });
        if (!letter)
            return reply.code(404).send({ error: "Not found" });
        return { coverLetter: letter };
    });
    async function update(request, reply) {
        const { id } = request.params;
        const parsed = coverLetterInput_1.coverLetterUpdate.safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const existing = await db.coverLetter.findFirst({ where: { id, userId: request.user.userId } });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        const { title, body, resumeId, tone, targetRole, targetCompany } = parsed.data;
        if (resumeId !== undefined && !(await ownResume(request.user.userId, resumeId))) {
            return reply.code(404).send({ error: "Resume not found" });
        }
        if (resumeId && resumeId !== existing.resumeId) {
            const taken = await db.coverLetter.findUnique({ where: { resumeId }, select: { id: true } });
            if (taken)
                return reply.code(409).send({ error: "That resume already has a cover letter" });
        }
        const letter = await db.coverLetter.update({
            where: { id },
            data: {
                title: title === undefined ? undefined : (0, coverLetterInput_1.cleanTitle)(title),
                body,
                resumeId: resumeId === undefined ? undefined : resumeId,
                tone,
                targetRole: targetRole === undefined ? undefined : targetRole?.trim() || null,
                targetCompany: targetCompany === undefined ? undefined : targetCompany?.trim() || null,
            },
        });
        return { coverLetter: letter };
    }
    app.put("/cover-letters/:id", { preHandler: [app.authenticate] }, update);
    app.patch("/cover-letters/:id", { preHandler: [app.authenticate] }, update);
    app.delete("/cover-letters/:id", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const existing = await db.coverLetter.findFirst({ where: { id, userId: request.user.userId }, select: { id: true } });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        await db.coverLetter.delete({ where: { id } });
        return { ok: true };
    });
    app.get("/cover-letters/:id/download", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const format = String(request.query.format || "txt").toLowerCase();
        if (format !== "txt" && format !== "docx" && format !== "pdf")
            return reply.code(400).send({ error: "Unsupported format" });
        const userId = request.user.userId;
        const letter = await db.coverLetter.findFirst({ where: { id, userId } });
        if (!letter)
            return reply.code(404).send({ error: "Not found" });
        const resume = letter.resumeId
            ? await db.resume.findFirst({ where: { id: letter.resumeId, userId }, select: { content: true, design: true } })
            : null;
        const user = await db.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
        const doc = {
            title: letter.title,
            body: letter.body,
            facts: (0, coverLetterGen_1.letterFacts)(resume?.content ?? null, user?.name, user?.email),
            targetCompany: letter.targetCompany,
            targetRole: letter.targetRole,
            date: letter.generatedAt ?? letter.updatedAt ?? new Date(),
            pageSize: pageSizeOf(resume?.design),
        };
        const name = (0, coverLetterInput_1.letterFileName)(letter.title);
        const base = /cover letter/i.test(name) ? name.replace(/\s+/g, "_") : `${name.replace(/\s+/g, "_")}_Cover_Letter`;
        const encoded = encodeURIComponent(base);
        const disposition = (ext) => `attachment; filename="${base}.${ext}"; filename*=UTF-8''${encoded}.${ext}`;
        if (format === "txt") {
            return reply.header("Content-Type", exportFormats_1.EXPORT_MIME.txt).header("Content-Disposition", disposition("txt")).send((0, coverLetterGen_1.letterText)(doc));
        }
        if (format === "docx") {
            const buffer = await (0, coverLetterGen_1.letterDocx)(doc);
            return reply.header("Content-Type", exportFormats_1.EXPORT_MIME.docx).header("Content-Disposition", disposition("docx")).send(buffer);
        }
        try {
            const pdf = await renderPdf((0, coverLetterGen_1.letterHtml)(doc), doc.pageSize ?? "A4");
            return reply.header("Content-Type", "application/pdf").header("Content-Disposition", disposition("pdf")).send(pdf);
        }
        catch (err) {
            request.log.error({ err }, "Cover letter PDF failed");
            return reply.code(500).send((0, exportFormats_1.exportErrorBody)(err));
        }
    });
}
