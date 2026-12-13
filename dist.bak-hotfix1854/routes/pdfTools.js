"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.pdfToolRoutes = pdfToolRoutes;
exports.adminPdfToolRoutes = adminPdfToolRoutes;
const node_fs_1 = require("node:fs");
const promises_1 = __importDefault(require("node:fs/promises"));
const node_path_1 = __importDefault(require("node:path"));
const promises_2 = require("node:stream/promises");
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const adminAuth_1 = require("../lib/adminAuth");
const adminAudit_1 = require("../lib/adminAudit");
const exportSettings_1 = require("../lib/exportSettings");
const pdfToolSettings_1 = require("../lib/pdfToolSettings");
const pdfServer_1 = require("../lib/pdfServer");
const pdfSign_1 = require("../lib/pdfSign");
const pdfTools_1 = require("../shared/pdfTools");
const HOUR = 3_600_000;
/** Small in-memory guard so a script cannot hammer the usage endpoint (one process on the box). */
const hits = new Map();
/** Per user and per route (one busy route must not block another, e.g. a refund or digital signing). */
function tooFast(userId, perMinute = 60, route = "usage") {
    const now = Date.now();
    const key = `${route}:${userId}`;
    const list = (hits.get(key) ?? []).filter((t) => now - t < 60_000);
    list.push(now);
    hits.set(key, list);
    if (hits.size > 5000)
        for (const [k, v] of hits)
            if (!v.some((t) => now - t < 60_000))
                hits.delete(k);
    return list.length > perMinute;
}
async function planOf(userId, role) {
    const u = await prisma_1.prisma.user.findUnique({ where: { id: userId }, select: { role: true, plan: true } });
    return (0, exportSettings_1.exportPlanOf)(u?.role ?? role, u?.plan);
}
/** Same JSON for a blocked task on every route: code PDF_LIMIT (+ upgrade hint) or PDF_TOOL_UNAVAILABLE. */
async function sendBlocked(reply, check, plan, userId, tool, since) {
    if (check.reason === "unknown")
        return reply.code(404).send({ error: check.message, code: "PDF_TOOL_UNKNOWN" });
    if (check.reason === "not_live" || check.reason === "disabled") {
        return reply.code(403).send({ error: check.message, code: "PDF_TOOL_UNAVAILABLE" });
    }
    let retryAfter;
    if (check.reason === "hourly") {
        const oldest = await prisma_1.prisma.pdfToolEvent.findFirst({ where: { userId, tool, createdAt: { gte: since } }, orderBy: { createdAt: "asc" }, select: { createdAt: true } });
        retryAfter = oldest ? Math.max(1, Math.ceil((oldest.createdAt.getTime() + HOUR - Date.now()) / 1000)) : 3600;
        reply.header("Retry-After", String(retryAfter));
    }
    return reply.code(check.reason === "hourly" ? 429 : 403).send({
        error: check.message,
        code: "PDF_LIMIT",
        reason: check.reason,
        limit: check.limit,
        plan,
        upgrade: plan === "free",
        ...(retryAfter ? { retryAfter } : {}),
    });
}
/**
 * BUG-1622 / BUG-1629: count + check + record in ONE transaction, serialised per user and tool with a
 * Postgres advisory lock, so parallel requests cannot all see "2 of 3 used". The reserved event
 * is deleted again by the caller when the task fails.
 */
async function reserveTask(userId, tool, since, check, data) {
    return prisma_1.prisma.$transaction(async (tx) => {
        await tx.$executeRaw `SELECT pg_advisory_xact_lock(hashtext(${"pdf:" + userId + ":" + tool}))`;
        const used = await tx.pdfToolEvent.count({ where: { userId, tool, createdAt: { gte: since } } });
        const c = check(used);
        if (!c.ok)
            return { check: c, used, eventId: null };
        const ev = await tx.pdfToolEvent.create({ data: { userId, tool, ...data }, select: { id: true } });
        return { check: c, used, eventId: ev.id };
    });
}
const FAILED = ":failed";
/** BUG-1735: event name for a digital signature (own hourly count, same limit as Sign PDF). */
const DIGITAL_SIGN = "sign:digital";
const FAILED_PER_HOUR = 5;
const usageSchema = zod_1.z.object({
    tool: zod_1.z.string().min(1).max(40),
    files: zod_1.z.array(zod_1.z.object({ size: zod_1.z.number().int().min(0).max(5 * 1024 * 1024 * 1024) })).min(1).max(500),
    feature: zod_1.z.enum(pdfTools_1.PDF_TOOL_FEATURES).optional(),
});
/**
 * PDF Tools (user side). Browser tools never upload files: before a task runs the page asks
 * POST /pdf-tools/usage, which checks the plan limits (files per task, MB per file, tasks per hour)
 * server-side and records the task. A blocked task returns code PDF_LIMIT + upgrade hint.
 */
async function pdfToolRoutes(app) {
    // BUG-1754: plan limits and on/off states are never cached by browsers or proxies
    app.addHook("onSend", async (_request, reply, payload) => {
        if (!reply.getHeader("cache-control"))
            reply.header("Cache-Control", "no-store");
        return payload;
    });
    /**
     * BUG-1517: public on/off state of every tool (no sign-in), for the static /tools pages and the
     * tool screens. The run routes refuse a switched-off tool on their own (PDF_TOOL_UNAVAILABLE).
     */
    app.get("/pdf-tools/status", async () => {
        const settings = await (0, pdfToolSettings_1.getPdfToolSettings)();
        return {
            tools: Object.fromEntries(pdfTools_1.PDF_TOOL_DEFS.map((t) => [t.id, { live: t.live, enabled: Boolean(settings.tools[t.id]?.enabled) }])),
        };
    });
    app.get("/pdf-tools/limits", { preHandler: [app.authenticate] }, async (request) => {
        const userId = request.user.userId;
        const [settings, plan] = await Promise.all([(0, pdfToolSettings_1.getPdfToolSettings)(), planOf(userId, request.user.role)]);
        const used = await prisma_1.prisma.pdfToolEvent.groupBy({
            by: ["tool"],
            where: { userId, createdAt: { gte: new Date(Date.now() - HOUR) } },
            _count: { _all: true },
            _min: { createdAt: true },
        });
        const usedBy = new Map(used.map((u) => [u.tool, u._count._all]));
        // BUG-1519: seconds until the oldest task of the hour drops out (the popup shows the wait time).
        const now = Date.now();
        const resetBy = new Map(used.map((u) => [u.tool, u._min.createdAt ? Math.max(1, Math.ceil((u._min.createdAt.getTime() + HOUR - now) / 1000)) : 0]));
        const editTextProOnly = settings.features.editTextProOnly;
        return {
            plan,
            features: { editText: { proOnly: editTextProOnly, allowed: !editTextProOnly || plan !== "free" } },
            tools: Object.fromEntries(pdfTools_1.PDF_TOOL_DEFS.map((t) => {
                const st = settings.tools[t.id];
                const lim = plan === "pro" ? st.pro : st.free;
                return [
                    t.id,
                    {
                        live: t.live,
                        enabled: st.enabled,
                        multi: t.multi,
                        // Admin: no caps (0 = unlimited for perHour; a large MB/file cap keeps the browser safe).
                        maxMb: plan === "admin" ? 500 : lim.maxMb,
                        maxFiles: plan === "admin" ? (t.multi ? 500 : 1) : lim.maxFiles,
                        perHour: plan === "admin" ? 0 : lim.perHour,
                        usedThisHour: usedBy.get(t.id) ?? 0,
                        resetInSec: resetBy.get(t.id) ?? 0,
                        kind: t.kind,
                        pro: { maxMb: st.pro.maxMb, maxFiles: st.pro.maxFiles, perHour: st.pro.perHour },
                    },
                ];
            })),
        };
    });
    app.post("/pdf-tools/usage", { preHandler: [app.authenticate] }, async (request, reply) => {
        const userId = request.user.userId;
        if (tooFast(userId, 60, "usage"))
            return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
        const parsed = usageSchema.safeParse(request.body);
        if (!parsed.success)
            return reply.code(400).send({ error: "Invalid PDF task" });
        const { tool, files, feature } = parsed.data;
        if (pdfTools_1.PDF_TOOL_DEFS.find((t) => t.id === tool)?.kind === "server")
            return reply.code(400).send({ error: "This tool runs on the server: use /pdf-tools/run.", code: "PDF_SERVER_TOOL" });
        const [settings, plan] = await Promise.all([(0, pdfToolSettings_1.getPdfToolSettings)(), planOf(userId, request.user.role)]);
        const since = new Date(Date.now() - HOUR);
        const sizes = files.map((f) => f.size);
        const bytes = Math.min(2_000_000_000, sizes.reduce((a, b) => a + b, 0));
        const r = await reserveTask(userId, tool, since, (used) => (0, pdfTools_1.checkPdfTask)(settings, plan, tool, sizes, used, feature), { files: files.length, bytes });
        if (!r.check.ok)
            return sendBlocked(reply, r.check, plan, userId, tool, since);
        const usedThisHour = r.used;
        const st = settings.tools[tool];
        const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
        return { ok: true, taskId: r.eventId, usedThisHour: usedThisHour + 1, perHour, remaining: perHour ? Math.max(0, perHour - usedThisHour - 1) : null };
    });
    /**
     * BUG-1646: a browser task that failed (bad input, the worker threw) gives its hourly slot back.
     * The event is kept as "<tool>:failed" (so it no longer counts for the tool). Only the owner's own
     * task, within 10 minutes, and at most FAILED_PER_HOUR per user per hour, so it cannot be used to
     * run tasks without limits.
     */
    app.post("/pdf-tools/usage/:id/failed", { preHandler: [app.authenticate] }, async (request, reply) => {
        const userId = request.user.userId;
        if (tooFast(userId, 60, "refund"))
            return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
        const id = String(request.params.id || "").slice(0, 64);
        const ev = await prisma_1.prisma.pdfToolEvent.findFirst({ where: { id, userId }, select: { id: true, tool: true, createdAt: true } });
        if (!ev || ev.tool.endsWith(FAILED))
            return reply.code(404).send({ error: "Task not found.", code: "PDF_TASK_UNKNOWN" });
        if (Date.now() - ev.createdAt.getTime() > 10 * 60_000)
            return reply.code(409).send({ error: "This task can no longer be given back.", code: "PDF_TASK_OLD" });
        const failed = await prisma_1.prisma.pdfToolEvent.count({ where: { userId, tool: { endsWith: FAILED }, createdAt: { gte: new Date(Date.now() - HOUR) } } });
        if (failed >= FAILED_PER_HOUR)
            return reply.code(429).send({ error: "Too many failed tasks this hour; this one still counts.", code: "PDF_TASK_REFUND_LIMIT" });
        await prisma_1.prisma.pdfToolEvent.update({ where: { id: ev.id }, data: { tool: `${ev.tool}${FAILED}`.slice(0, 64) } });
        return { ok: true };
    });
    /**
     * BUG-1665: certificate-based signature (self-signed, PAdES) for a PDF the user just signed in
     * Sign PDF. Runs on the server with the caller's OWN key only; the visual signing in the browser
     * already counted the Sign task; BUG-1735: the digital signature is counted too ("sign:digital", the Sign hourly limit).
     * The upload is kept in memory only (Sign PDF's size limit) and never stored.
     */
    app.post("/pdf-tools/sign/digital", { preHandler: [app.authenticate] }, async (request, reply) => {
        const userId = request.user.userId;
        if (tooFast(userId, 10, "sign"))
            return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
        if (!request.isMultipart())
            return reply.code(400).send({ error: "Upload a file.", code: "NO_FILE" });
        const [settings, plan, user] = await Promise.all([(0, pdfToolSettings_1.getPdfToolSettings)(), planOf(userId, request.user.role), prisma_1.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } })]);
        if (!user)
            return reply.code(401).send({ error: "Sign in again.", code: "UNAUTHORIZED" });
        const st = settings.tools.sign;
        // BUG-1770: switched off means off for admins too, with the same reply as /usage and /run/:tool
        if (!st?.enabled)
            return reply.code(403).send({ error: "Sign PDF is turned off right now.", code: "PDF_TOOL_UNAVAILABLE" });
        const maxMb = plan === "admin" ? 100 : (plan === "pro" ? st.pro : st.free).maxMb;
        // BUG-1735: each digital signature counts as a task ("sign:digital") with the Sign tool's hourly limit,
        // reserved before the upload is read; a signature that fails gives its slot back.
        const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
        const since = new Date(Date.now() - HOUR);
        const r = await reserveTask(userId, DIGITAL_SIGN, since, (used) => (perHour && used >= perHour ? { ok: false, reason: "hourly", limit: perHour, message: `Your ${plan === "pro" ? "Pro" : "Free"} plan allows ${perHour} digital signatures per hour.` } : { ok: true }), { files: 1, bytes: 0 });
        if (!r.check.ok)
            return sendBlocked(reply, r.check, plan, userId, DIGITAL_SIGN, since);
        const giveBack = () => (r.eventId ? prisma_1.prisma.pdfToolEvent.delete({ where: { id: r.eventId } }).catch(() => undefined) : undefined);
        let pdf = null;
        const fields = {};
        for await (const part of request.parts({ limits: { fileSize: maxMb * 1024 * 1024 + 1, files: 1, fields: 4, fieldSize: 200 } })) {
            if (part.type === "file") {
                pdf = await part.toBuffer().catch(() => null);
                if (!pdf || part.file.truncated) {
                    await giveBack();
                    return reply.code(413).send({ error: `The file is larger than ${maxMb} MB.`, code: "PDF_LIMIT", reason: "file_size" });
                }
            }
            else
                fields[part.fieldname] = String(part.value ?? "").slice(0, 200);
        }
        if (!pdf?.length) {
            await giveBack();
            return reply.code(400).send({ error: "Choose a file to upload.", code: "NO_FILE" });
        }
        try {
            const out = await (0, pdfSign_1.signPdfDigital)(userId, { name: user.name || user.email, email: user.email }, pdf, { reason: fields.reason, location: fields.location });
            if (r.eventId)
                await prisma_1.prisma.pdfToolEvent.update({ where: { id: r.eventId }, data: { bytes: Math.min(2_000_000_000, pdf.length) } }).catch(() => undefined);
            return reply.header("Content-Type", "application/pdf").header("Cache-Control", "no-store").send(out);
        }
        catch (err) {
            await giveBack();
            if (err instanceof pdfSign_1.PdfSignError)
                return reply.code(err.status).send({ error: err.message, code: err.code });
            request.log.error({ err: String(err).slice(0, 200) }, "digital sign failed");
            return reply.code(500).send({ error: "The PDF could not be signed. Try again.", code: "SIGN_FAILED" });
        }
    });
    /** BUG-1665: the caller's PUBLIC self-signed certificate (to check the fingerprint or trust it). Never the key. */
    app.get("/pdf-tools/sign/certificate", { preHandler: [app.authenticate] }, async (request, reply) => {
        const userId = request.user.userId;
        if (tooFast(userId, 60, "cert"))
            return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
        const user = await prisma_1.prisma.user.findUnique({ where: { id: userId }, select: { name: true, email: true } });
        if (!user)
            return reply.code(401).send({ error: "Sign in again.", code: "UNAUTHORIZED" });
        const c = await (0, pdfSign_1.userCertificate)(userId, { name: user.name || user.email, email: user.email });
        return reply.header("Cache-Control", "no-store").send(c);
    });
    /**
     * Server tools (qpdf / LibreOffice). One file per task, streamed to a private job folder, checked
     * against the plan (size, tasks per hour), processed, sent back, then deleted. A failed conversion
     * does not count toward the hourly limit.
     */
    app.post("/pdf-tools/run/:tool", { preHandler: [app.authenticate] }, async (request, reply) => {
        const userId = request.user.userId;
        const tool = request.params.tool;
        if (tooFast(userId, 20, "run"))
            return reply.code(429).header("Retry-After", "60").send({ error: "Too many requests. Slow down.", code: "RATE_LIMITED" });
        const def = pdfTools_1.PDF_TOOL_DEFS.find((t) => t.id === tool);
        if (!def || def.kind !== "server")
            return reply.code(404).send({ error: "Unknown PDF tool.", code: "PDF_TOOL_UNKNOWN" });
        if (!request.isMultipart())
            return reply.code(400).send({ error: "Upload a file.", code: "NO_FILE" });
        const ready = (0, pdfServer_1.serverToolsReady)();
        if (!(def.id === "word-to-pdf" || def.id === "excel-to-pdf" ? ready.office : ready.qpdf)) {
            return reply.code(503).send({ error: `${def.title} is not available on this server yet.`, code: "PDF_TOOL_UNAVAILABLE" });
        }
        const [settings, plan] = await Promise.all([(0, pdfToolSettings_1.getPdfToolSettings)(), planOf(userId, request.user.role)]);
        const since = new Date(Date.now() - HOUR);
        // BUG-1622: reserve the hourly slot (enabled, live, hourly) BEFORE reading the upload; the
        // `finally` below gives it back when the task fails or is rejected.
        const pre = await reserveTask(userId, tool, since, (used) => (0, pdfTools_1.checkPdfTask)(settings, plan, tool, [0], used), { files: 1, bytes: 0 });
        if (!pre.check.ok)
            return sendBlocked(reply, pre.check, plan, userId, tool, since);
        const usedThisHour = pre.used;
        let eventId = pre.eventId;
        const st = settings.tools[tool];
        const maxMb = plan === "admin" ? 100 : (plan === "pro" ? st.pro : st.free).maxMb;
        let dir = "";
        try {
            dir = await (0, pdfServer_1.newJobDir)();
            const fields = {};
            let input = "";
            let name = "";
            let truncated = false;
            const parts = request.parts({ limits: { fileSize: maxMb * 1024 * 1024 + 1, files: 1, fields: 8, fieldSize: 300 } });
            for await (const part of parts) {
                if (part.type === "file") {
                    if (input || part.fieldname !== "file") {
                        part.file.resume();
                        continue;
                    }
                    name = (part.filename || "file").replace(/[\\/\u0000-\u001f]/g, "").slice(-120) || "file";
                    const ext = node_path_1.default.extname(name).slice(1).toLowerCase();
                    const allowed = def.id === "word-to-pdf" || def.id === "excel-to-pdf" ? pdfServer_1.OFFICE_EXT[def.id] : ["pdf"];
                    if (!allowed.includes(ext)) {
                        part.file.resume();
                        throw new pdfServer_1.PdfServerError(415, "UNSUPPORTED_FORMAT", `Choose a ${allowed.map((e) => "." + e).join(", ")} file.`);
                    }
                    input = node_path_1.default.join(dir, `input.${ext}`);
                    await (0, promises_2.pipeline)(part.file, (0, node_fs_1.createWriteStream)(input, { mode: 0o600 }));
                    truncated = part.file.truncated;
                }
                else {
                    // BUG-1627: keep enough to notice an over-long password instead of cutting it silently
                    fields[part.fieldname] = String(part.value ?? "").slice(0, 1024);
                }
            }
            if (!input)
                throw new pdfServer_1.PdfServerError(400, "NO_FILE", "Choose a file to upload.");
            const size = truncated ? maxMb * 1024 * 1024 + 1 : (await promises_1.default.stat(input)).size;
            if (size === 0)
                throw new pdfServer_1.PdfServerError(422, "EMPTY_FILE", "The file is empty.");
            const check = (0, pdfTools_1.checkPdfTask)(settings, plan, tool, [size], usedThisHour);
            if (!check.ok)
                return sendBlocked(reply, check, plan, userId, tool, since);
            if (def.id === "word-to-pdf" || def.id === "excel-to-pdf") {
                if (!(0, pdfServer_1.officeMagicOk)(node_path_1.default.extname(input).slice(1), await (0, pdfServer_1.sniff)(input)))
                    throw new pdfServer_1.PdfServerError(415, "UNSUPPORTED_FORMAT", "This file does not look like the type its name says.");
            }
            if (eventId)
                await prisma_1.prisma.pdfToolEvent.update({ where: { id: eventId }, data: { bytes: size } });
            let out;
            let note = "";
            if (def.id === "repair")
                out = await (0, pdfServer_1.repairPdf)(dir, input);
            else if (def.id === "protect") {
                const password = fields.password ?? "";
                if (password.length < 4)
                    throw new pdfServer_1.PdfServerError(400, "BAD_PASSWORD", "Use a password with at least 4 characters.");
                if ((0, pdfServer_1.pdfPasswordTooLong)(password) || (0, pdfServer_1.pdfPasswordTooLong)(fields.ownerPassword ?? ""))
                    throw new pdfServer_1.PdfServerError(400, "BAD_PASSWORD", `Use a shorter password: at most ${pdfServer_1.PDF_PASSWORD_MAX} bytes (${pdfServer_1.PDF_PASSWORD_MAX} English characters, about 60 Urdu letters).`);
                if (fields.ownerPassword && fields.ownerPassword.length < 4)
                    throw new pdfServer_1.PdfServerError(400, "BAD_PASSWORD", "Use a permissions password with at least 4 characters.");
                if (fields.ownerPassword && fields.ownerPassword === password)
                    throw new pdfServer_1.PdfServerError(400, "BAD_PASSWORD", "The permissions password must be different from the open password.");
                out = await (0, pdfServer_1.protectPdf)(dir, input, {
                    password,
                    ownerPassword: fields.ownerPassword || undefined,
                    allowPrint: fields.allowPrint !== "0",
                    allowCopy: fields.allowCopy === "1",
                    allowEdit: fields.allowEdit === "1",
                    allowComments: fields.allowComments === undefined ? undefined : fields.allowComments === "1",
                    allowForms: fields.allowForms === undefined ? undefined : fields.allowForms === "1",
                    allowAssemble: fields.allowAssemble === undefined ? undefined : fields.allowAssemble === "1",
                });
            }
            else if (def.id === "unlock") {
                const r = await (0, pdfServer_1.unlockPdf)(dir, input, fields.password ?? "");
                out = r.file;
                if (!r.wasLocked)
                    note = "not-locked";
            }
            else
                out = await (0, pdfServer_1.officeToPdf)(dir, input);
            const base = node_path_1.default.parse(name).name.replace(/[^\p{L}\p{N} ._-]+/gu, "").trim().slice(0, 80) || "document";
            const suffix = def.id === "repair" ? "-repaired" : def.id === "protect" ? "-protected" : def.id === "unlock" ? "-unlocked" : "";
            const fileName = `${base}${suffix}.pdf`;
            // BUG-1624: size-capped and streamed (not held in memory). The open handle keeps the data
            // readable after `finally` removes the job folder.
            const outSize = await (0, pdfServer_1.checkOutput)(out);
            const fh = await promises_1.default.open(out, "r");
            const body = fh.createReadStream();
            const perHour = plan === "admin" ? 0 : (plan === "pro" ? st.pro : st.free).perHour;
            reply
                .header("Content-Type", "application/pdf")
                .header("Content-Disposition", `attachment; filename="${fileName.replace(/[^\x20-\x7e]/g, "_").replace(/"/g, "")}"; filename*=UTF-8''${encodeURIComponent(fileName)}`)
                .header("Cache-Control", "no-store")
                .header("X-Pdf-Remaining", perHour ? String(Math.max(0, perHour - usedThisHour - 1)) : "unlimited");
            if (note)
                reply.header("X-Pdf-Note", note);
            reply.header("Content-Length", String(outSize));
            eventId = null; // success: keep the event
            return reply.send(body);
        }
        catch (err) {
            if (err instanceof pdfServer_1.PdfServerError) {
                if (err.status === 400 || err.status === 415 || err.status === 422)
                    request.log.info({ tool, code: err.code }, "pdf server tool rejected");
                return reply.code(err.status).send({ error: err.message, code: err.code });
            }
            const e = err;
            if (e.code === "FST_REQ_FILE_TOO_LARGE" || e.statusCode === 413) {
                return reply.code(403).send({ error: `Your plan allows files up to ${maxMb} MB for ${def.title}.`, code: "PDF_LIMIT", reason: "file_size", limit: maxMb, plan, upgrade: plan === "free" });
            }
            throw err;
        }
        finally {
            if (eventId)
                await prisma_1.prisma.pdfToolEvent.delete({ where: { id: eventId } }).catch(() => undefined);
            if (dir)
                await (0, pdfServer_1.removeJobDir)(dir);
        }
    });
}
const limitSchema = zod_1.z.object({
    maxMb: zod_1.z.number().int().min(pdfTools_1.PDF_LIMIT_BOUNDS.maxMb[0]).max(pdfTools_1.PDF_LIMIT_BOUNDS.maxMb[1]),
    maxFiles: zod_1.z.number().int().min(pdfTools_1.PDF_LIMIT_BOUNDS.maxFiles[0]).max(pdfTools_1.PDF_LIMIT_BOUNDS.maxFiles[1]),
    perHour: zod_1.z.number().int().min(pdfTools_1.PDF_LIMIT_BOUNDS.perHour[0]).max(pdfTools_1.PDF_LIMIT_BOUNDS.perHour[1]),
});
const settingsSchema = zod_1.z.object({
    tools: zod_1.z.record(zod_1.z.string().max(40), zod_1.z.object({ enabled: zod_1.z.boolean(), free: limitSchema, pro: limitSchema })).default({}),
    features: zod_1.z.object({ editTextProOnly: zod_1.z.boolean() }).partial().optional(),
});
/** Admin Settings > PDF Tools limits (mounted under /admin; read = console access, write = System). */
async function adminPdfToolRoutes(app) {
    app.addHook("onRequest", (0, adminAuth_1.adminGuard)(app));
    // BUG-1754: the admin view always shows what is saved (no cached GET after a save)
    app.addHook("onSend", async (_request, reply, payload) => {
        if (!reply.getHeader("cache-control"))
            reply.header("Cache-Control", "no-store");
        return payload;
    });
    async function usage24h() {
        const rows = await prisma_1.prisma.pdfToolEvent.groupBy({
            by: ["tool"],
            where: { createdAt: { gte: new Date(Date.now() - 24 * HOUR) } },
            _count: { _all: true },
        });
        return Object.fromEntries(rows.filter((r) => !r.tool.endsWith(FAILED)).map((r) => [r.tool, r._count._all]));
    }
    app.get("/settings/pdf-tools", async () => ({
        settings: await (0, pdfToolSettings_1.getPdfToolSettings)(true),
        catalog: pdfTools_1.PDF_TOOL_DEFS,
        usage24h: await usage24h(),
    }));
    app.put("/settings/pdf-tools", async (request, reply) => {
        const parsed = settingsSchema.safeParse(request.body);
        if (!parsed.success) {
            const issue = parsed.error.issues[0];
            return reply.code(400).send({ error: `${issue?.path.join(".") || "settings"}: ${issue?.message || "invalid value"}` });
        }
        const unknown = Object.keys(parsed.data.tools).filter((id) => !pdfTools_1.PDF_TOOL_DEFS.some((t) => t.id === id));
        if (unknown.length)
            return reply.code(400).send({ error: `Unknown tool: ${unknown[0]}` });
        // BUG-1753: Pro files per task is capped (the owner's decision); say so instead of lowering it silently
        const over = Object.entries(parsed.data.tools).find(([id, t]) => pdfTools_1.PDF_TOOL_DEFS.find((d) => d.id === id)?.multi && t.pro.maxFiles > pdfTools_1.PRO_MAX_FILES);
        if (over)
            return reply.code(400).send({ error: `${pdfTools_1.PDF_TOOL_DEFS.find((d) => d.id === over[0])?.title}: Pro files per task can be at most ${pdfTools_1.PRO_MAX_FILES}.` });
        const before = await (0, pdfToolSettings_1.getPdfToolSettings)(true);
        const settings = await (0, pdfToolSettings_1.savePdfToolSettings)({ tools: { ...before.tools, ...parsed.data.tools }, features: { ...before.features, ...(parsed.data.features ?? {}) } });
        const changed = Object.keys(parsed.data.tools).filter((id) => JSON.stringify(before.tools[id]) !== JSON.stringify(settings.tools[id]));
        if (before.features.editTextProOnly !== settings.features.editTextProOnly)
            changed.push("features.editTextProOnly");
        await (0, adminAudit_1.auditAdmin)(request, "settings.pdfTools", "settings", "pdfTools", { changed });
        return { settings, catalog: pdfTools_1.PDF_TOOL_DEFS, usage24h: await usage24h() };
    });
}
