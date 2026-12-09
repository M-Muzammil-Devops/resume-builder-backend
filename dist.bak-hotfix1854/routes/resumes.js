"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tooLongError = tooLongError;
exports.parseShareBody = parseShareBody;
exports.resumeRoutes = resumeRoutes;
const node_crypto_1 = require("node:crypto");
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const gemini_1 = require("../ai/gemini");
const coverLetterService_1 = require("../lib/coverLetterService");
const coverLetterGen_1 = require("../lib/coverLetterGen");
const planGate_1 = require("../lib/planGate");
const userDashboard_1 = require("./userDashboard");
const publicResume_1 = require("../lib/publicResume");
const httpErrors_1 = require("../lib/httpErrors");
const resumeContent_1 = require("../lib/resumeContent");
const resumeSchema_1 = require("../lib/resumeSchema");
/** BUG-1402: one over-long field is a 400, never silently stored or truncated. */
function tooLongError(input) {
    const header = (0, resumeSchema_1.oversizedHeaderField)(input.content);
    if (header)
        return `${header.path} is too long (max ${header.max} characters).`;
    const hit = (0, resumeSchema_1.oversizedField)(input.content, resumeSchema_1.MAX_FIELD_CHARS, "content") || (0, resumeSchema_1.oversizedField)(input.design, 200, "design");
    return hit ? `${hit} is too long (max ${hit.startsWith("design") ? 200 : resumeSchema_1.MAX_FIELD_CHARS} characters).` : null;
}
const SHARE_DAYS = new Set([7, 30]);
function parseShareBody(body) {
    if (!body || typeof body !== "object")
        return { error: "Invalid share settings." };
    const enabled = body.enabled;
    const raw = body.expiresInDays;
    if (typeof enabled !== "boolean")
        return { error: "enabled must be true or false." };
    if (raw == null)
        return { enabled, expiresInDays: null };
    if (typeof raw !== "number" || !Number.isInteger(raw) || !SHARE_DAYS.has(raw)) {
        return { error: "expiresInDays must be 7, 30, or empty." };
    }
    return { enabled, expiresInDays: raw };
}
function toDoc(row) {
    return {
        id: row.id,
        title: row.title,
        templateId: row.templateId,
        layoutKey: row.layoutKey,
        content: (0, resumeContent_1.storedResumeContent)(row.content),
        design: row.design,
        isComplete: row.isComplete,
        shareEnabled: row.shareEnabled ?? false,
        shareToken: row.shareToken ?? null,
        shareExpiresAt: row.shareExpiresAt ? row.shareExpiresAt.toISOString() : null,
        updatedAt: row.updatedAt.toISOString(),
    };
}
async function resumeRoutes(app) {
    app.get("/resumes", { preHandler: [app.authenticate] }, async (request) => {
        const rows = await prisma_1.prisma.resume.findMany({
            where: { userId: request.user.userId },
            orderBy: { updatedAt: "desc" },
        });
        return { resumes: rows.map(toDoc) };
    });
    app.get("/resumes/:id", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const row = await prisma_1.prisma.resume.findFirst({
            where: { id, userId: request.user.userId },
        });
        if (!row)
            return reply.code(404).send({ error: "Not found" });
        return { resume: toDoc(row) };
    });
    app.post("/resumes", { preHandler: [app.authenticate] }, async (request, reply) => {
        const body = zod_1.z
            .object({
            title: zod_1.z.string().trim().min(1).max(100),
            templateId: zod_1.z.string().min(1).max(100),
            layoutKey: zod_1.z.string().min(1).max(100),
            content: zod_1.z.object({ sections: zod_1.z.array(zod_1.z.unknown()) }).passthrough(),
            design: zod_1.z.record(zod_1.z.string(), zod_1.z.unknown()).optional(),
        })
            .safeParse(request.body);
        // BUG-1103: a bad body is a 400 with a short message, never a raw Prisma/Zod dump.
        if (!body.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(body.error).body);
        const tooLong = tooLongError(body.data);
        if (tooLong)
            return reply.code(400).send({ error: tooLong });
        const invalid = (0, resumeSchema_1.designError)(body.data.design) || (0, resumeSchema_1.photoUrlError)(body.data.content);
        if (invalid)
            return reply.code(400).send({ error: invalid });
        // Free plan: the "Resumes a Free account can keep" admin setting; Pro and admins are unlimited.
        const limited = await (0, userDashboard_1.resumeLimitError)(request.user);
        if (limited)
            return reply.code(402).send({ error: limited });
        const denied = await (0, planGate_1.planSaveDenied)(request.user, { sections: [] }, body.data);
        if (denied)
            return reply.code(402).send({ error: denied });
        const row = await prisma_1.prisma.resume.create({
            data: {
                userId: request.user.userId,
                title: body.data.title,
                templateId: body.data.templateId,
                layoutKey: body.data.layoutKey,
                content: (0, resumeContent_1.storedResumeContent)(body.data.content),
                design: (0, resumeContent_1.storedResumeDesign)(body.data.design),
            },
        });
        return { resume: toDoc(row) };
    });
    app.put("/resumes/:id", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const parsed = zod_1.z
            .object({
            title: zod_1.z.string().max(200).optional(),
            templateId: zod_1.z.string().max(100).optional(),
            layoutKey: zod_1.z.string().max(100).optional(),
            content: zod_1.z.any().optional(),
            design: zod_1.z.any().optional(),
            isComplete: zod_1.z.boolean().optional(),
        })
            .safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const body = parsed.data;
        const tooLong = tooLongError(body);
        if (tooLong)
            return reply.code(400).send({ error: tooLong });
        const invalid = (0, resumeSchema_1.designError)(body.design) || (0, resumeSchema_1.photoUrlError)(body.content);
        if (invalid)
            return reply.code(400).send({ error: invalid });
        const existing = await prisma_1.prisma.resume.findFirst({
            where: { id, userId: request.user.userId },
        });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        const denied = await (0, planGate_1.planSaveDenied)(request.user, existing.content, body);
        if (denied)
            return reply.code(402).send({ error: denied });
        const row = await prisma_1.prisma.resume.update({
            where: { id },
            data: {
                title: body.title === undefined
                    ? undefined
                    : body.title.trim().slice(0, 100) || "Untitled Resume",
                templateId: body.templateId,
                layoutKey: body.layoutKey,
                content: body.content === undefined ? undefined : (0, resumeContent_1.storedResumeContent)(body.content),
                design: body.design === undefined ? undefined : (0, resumeContent_1.storedResumeDesign)(body.design),
                isComplete: body.isComplete,
            },
        });
        // Batch 2: a real content/title change after the letter was written shows "regenerate cover letter?".
        const changed = (body.content !== undefined && (0, coverLetterGen_1.stableJson)((0, resumeContent_1.storedResumeContent)(body.content)) !== (0, coverLetterGen_1.stableJson)((0, resumeContent_1.storedResumeContent)(existing.content))) ||
            (body.title !== undefined && row.title !== existing.title);
        if (changed) {
            await prisma_1.prisma.coverLetter.updateMany({
                where: { resumeId: id, userId: request.user.userId, generatedAt: { not: null }, resumeUpdatedAfter: false },
                data: { resumeUpdatedAfter: true },
            });
        }
        return { resume: toDoc(row) };
    });
    app.delete("/resumes/:id", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const existing = await prisma_1.prisma.resume.findFirst({
            where: { id, userId: request.user.userId },
        });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        await prisma_1.prisma.resume.delete({ where: { id } });
        return { ok: true };
    });
    app.patch("/resumes/:id/share", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const body = parseShareBody(request.body ?? {});
        if ("error" in body)
            return reply.code(400).send({ error: body.error });
        const existing = await prisma_1.prisma.resume.findFirst({
            where: { id, userId: request.user.userId },
        });
        if (!existing)
            return reply.code(404).send({ error: "Not found" });
        const shareExpiresAt = body.enabled && body.expiresInDays
            ? new Date(Date.now() + body.expiresInDays * 24 * 60 * 60 * 1000)
            : null;
        const turningOn = body.enabled && !existing.shareEnabled;
        const shareToken = body.enabled
            ? turningOn || !existing.shareToken
                ? (0, node_crypto_1.randomBytes)(24).toString("base64url")
                : existing.shareToken
            : null;
        const row = await prisma_1.prisma.resume.update({
            where: { id },
            data: { shareEnabled: body.enabled, shareExpiresAt, shareToken },
        });
        return { resume: toDoc(row) };
    });
    app.get("/public/resumes/:id", async (request, reply) => {
        const { id } = request.params;
        const row = await prisma_1.prisma.resume.findFirst({ where: { shareToken: id, shareEnabled: true } });
        if (!row)
            return reply.code(404).send({ error: "This resume is not shared" });
        if (row.shareExpiresAt && row.shareExpiresAt.getTime() < Date.now()) {
            return reply.code(404).send({ error: "This share link has expired" });
        }
        return {
            resume: {
                id: row.id,
                title: row.title,
                templateId: row.templateId,
                layoutKey: row.layoutKey,
                content: (0, publicResume_1.redactPublicContent)((0, resumeContent_1.storedResumeContent)(row.content)),
                design: row.design,
            },
        };
    });
    app.post("/resumes/:id/complete", { preHandler: [app.authenticate] }, async (request, reply) => {
        const { id } = request.params;
        const parsed = zod_1.z
            .object({
            jobDescription: zod_1.z.string().max(16000).optional(),
            /** Batch 2: finalize only by default; the editor then opens the "Generate Cover Letter" dialog. */
            generateLetter: zod_1.z.boolean().optional(),
            tone: zod_1.z.enum(["professional", "concise", "enthusiastic"]).optional(),
            targetRole: zod_1.z.string().max(240).optional(),
            targetCompany: zod_1.z.string().max(240).optional(),
        })
            .safeParse(request.body ?? {});
        if (!parsed.success)
            return reply.code(400).send((0, httpErrors_1.publicError)(parsed.error).body);
        const body = parsed.data;
        const row = await prisma_1.prisma.resume.findFirst({
            where: { id, userId: request.user.userId },
        });
        if (!row)
            return reply.code(404).send({ error: "Not found" });
        const updated = await prisma_1.prisma.resume.update({
            where: { id },
            data: { isComplete: true },
        });
        if (!body.generateLetter) {
            const existingLetter = await prisma_1.prisma.coverLetter.findUnique({ where: { resumeId: id } });
            return { resume: toDoc(updated), coverLetter: existingLetter };
        }
        const { letter } = await (0, coverLetterService_1.generateAndSaveLetter)(prisma_1.prisma, gemini_1.coverLetterAi, {
            userId: request.user.userId,
            resume: updated,
            input: { tone: body.tone, targetRole: body.targetRole, targetCompany: body.targetCompany, jobDescription: body.jobDescription },
        });
        return { resume: toDoc(updated), coverLetter: letter };
    });
}
