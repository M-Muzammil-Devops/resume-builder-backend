"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LANDING_TEMPLATES_CACHE_PREFIX = void 0;
exports.adminRoutes = adminRoutes;
exports.landingTemplateRoutes = landingTemplateRoutes;
const geoip_1 = require("../lib/geoip");
const pdfSign_1 = require("../lib/pdfSign");
const zod_1 = require("zod");
const prisma_1 = require("../prisma");
const adminAuth_1 = require("../lib/adminAuth");
const redis_1 = require("../lib/redis");
const uploads_1 = require("../lib/uploads");
const env_1 = require("../config/env");
const adminSearch_1 = require("../lib/adminSearch");
const adminAudit_1 = require("../lib/adminAudit");
const DEPARTMENTS = [
    "DevOps",
    "Cloud",
    "SRE",
    "Platform",
    "Software Engineering",
    "Data",
    "Design",
    "Marketing",
    "Finance",
    "Healthcare",
    "Product",
    "Security",
    "QA",
    "Support",
    "Sales",
    "General",
];
function mapLanding(t) {
    return {
        ...t,
        image: (0, uploads_1.publicUploadUrl)(t.previewPath),
        pdfUrl: (0, uploads_1.publicUploadUrl)(t.pdfPath),
        templateId: `tmpl-landing-${t.id}`,
    };
}
/**
 * Admin API. Registered with prefix "/admin" (see index.ts); every route in this
 * plugin is behind adminGuard (auth + admin role), applied once at router level.
 */
/** Cache key prefix for the public landing templates list; invalidated on admin create/update/delete. */
exports.LANDING_TEMPLATES_CACHE_PREFIX = "landing:templates:v1";
async function adminRoutes(app) {
    app.addHook("onRequest", (0, adminAuth_1.adminGuard)(app));
    app.get("/me", async (request) => {
        const access = request.adminAccess;
        return {
            user: (0, adminAuth_1.adminOf)(request),
            access: access
                ? {
                    role: access.role,
                    source: access.source,
                    superAdmin: access.superAdmin,
                    canRead: access.canRead,
                    canWrite: access.canWrite,
                    canDelete: access.canDelete,
                    canBilling: access.canBilling,
                    canSystem: access.canSystem,
                }
                : null,
        };
    });
    app.get("/stats", async (request) => {
        const cacheKey = "admin:stats:v1";
        const cached = await (0, redis_1.cacheGet)(cacheKey);
        if (cached) {
            request.log.debug({ cache: "hit", key: cacheKey }, "admin stats cache");
            return cached;
        }
        const now = new Date();
        const startOfDay = new Date(now);
        startOfDay.setHours(0, 0, 0, 0);
        const startOfMonth = new Date(now.getFullYear(), now.getMonth(), 1);
        const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
        const [totalUsers, newToday, newMonth, activeToday, activeMonth, oldUsers, byCountry, templates, resumes, loginsToday,] = await Promise.all([
            prisma_1.prisma.user.count({ where: { role: "user", status: { not: "DELETED" } } }),
            prisma_1.prisma.user.count({ where: { role: "user", createdAt: { gte: startOfDay } } }),
            prisma_1.prisma.user.count({ where: { role: "user", createdAt: { gte: startOfMonth } } }),
            prisma_1.prisma.user.count({ where: { role: "user", lastLoginAt: { gte: startOfDay } } }),
            prisma_1.prisma.user.count({ where: { role: "user", lastLoginAt: { gte: startOfMonth } } }),
            prisma_1.prisma.user.count({ where: { role: "user", createdAt: { lt: thirtyDaysAgo } } }),
            prisma_1.prisma.user.groupBy({
                by: ["country"],
                where: { role: "user" },
                _count: { _all: true },
                orderBy: { _count: { country: "desc" } },
                take: 12,
            }),
            prisma_1.prisma.landingTemplate.count({ where: { isActive: true } }),
            prisma_1.prisma.resume.count(),
            prisma_1.prisma.loginEvent.count({ where: { createdAt: { gte: startOfDay } } }),
        ]);
        const recentUsers = await prisma_1.prisma.user.findMany({
            where: { role: "user" },
            orderBy: { createdAt: "desc" },
            take: 8,
            select: {
                id: true,
                email: true,
                name: true,
                location: true,
                country: true,
                createdAt: true,
                lastLoginAt: true,
            },
        });
        const payload = {
            totals: {
                users: totalUsers,
                newUsersToday: newToday,
                newUsersMonth: newMonth,
                oldUsers,
                dailyActive: activeToday,
                monthlyActive: activeMonth,
                loginsToday,
                templates,
                resumes,
            },
            locations: byCountry.map((r) => ({
                country: r.country || "Unknown",
                count: r._count._all,
            })),
            recentUsers,
            redis: (0, redis_1.redisStatus)(),
            generatedAt: now.toISOString(),
        };
        await (0, redis_1.cacheSet)(cacheKey, payload, 60);
        request.log.info({ totalUsers, newToday, templates }, "admin stats generated");
        return payload;
    });
    /** Users list: search (email / name), plan + status filters, pagination. Soft-deleted users only with status=DELETED. */
    app.get("/users", async (request) => {
        const q = zod_1.z
            .object({
            take: zod_1.z.coerce.number().min(1).max(200).optional(),
            skip: zod_1.z.coerce.number().min(0).optional(),
            search: zod_1.z.string().max(200).optional(),
            q: zod_1.z.string().max(200).optional(),
            plan: zod_1.z.enum(["all", "FREE", "PRO"]).optional(),
            status: zod_1.z.enum(["all", "ACTIVE", "SUSPENDED", "DELETED"]).optional(),
        })
            .parse(request.query);
        const take = q.take ?? 50;
        const skip = q.skip ?? 0;
        const where = {
            ...(0, adminSearch_1.adminUserWhere)(q.search ?? q.q),
            ...(q.plan && q.plan !== "all" ? { plan: q.plan } : {}),
            status: q.status && q.status !== "all" ? q.status : { not: "DELETED" },
        };
        const [users, total] = await Promise.all([
            prisma_1.prisma.user.findMany({
                where,
                orderBy: { createdAt: "desc" },
                take,
                skip,
                select: {
                    id: true,
                    email: true,
                    name: true,
                    role: true,
                    location: true,
                    country: true,
                    city: true,
                    plan: true,
                    status: true,
                    createdAt: true,
                    lastLoginAt: true,
                    emailVerifiedAt: true,
                    _count: { select: { resumes: true } },
                },
            }),
            prisma_1.prisma.user.count({ where }),
        ]);
        // Location: profile city / country, else the latest sign-in with a GeoIP result (looked up now when
        // the sign-in was not enriched yet), else the free-text profile location. Found values are saved back.
        const ids = users.filter((u) => !u.city || !u.country).map((u) => u.id);
        const geo = new Map();
        if (ids.length) {
            const events = await prisma_1.prisma.loginEvent.findMany({
                where: { userId: { in: ids }, OR: [{ country: { not: null } }, { city: { not: null } }, { ip: { not: null } }] },
                orderBy: { createdAt: "desc" },
                select: { userId: true, ip: true, city: true, country: true, countryCode: true },
                take: 2000,
            });
            let lookups = 0;
            for (const e of events) {
                if (geo.has(e.userId))
                    continue;
                if (e.country || e.city) {
                    geo.set(e.userId, e);
                }
                else if (e.ip && lookups < 50) {
                    lookups += 1;
                    const g = await (0, geoip_1.lookupIp)(e.ip).catch(() => null);
                    if (g && (g.country || g.city))
                        geo.set(e.userId, { city: g.city, country: g.country, countryCode: g.countryCode });
                }
            }
        }
        const rows = users.map((u) => {
            const g = geo.get(u.id);
            const city = u.city || g?.city || null;
            const country = u.country || g?.country || null;
            if (g && ((!u.city && g.city) || (!u.country && g.country))) {
                void prisma_1.prisma.user
                    .update({ where: { id: u.id }, data: { ...(!u.city && g.city ? { city: g.city } : {}), ...(!u.country && g.country ? { country: g.country } : {}) } })
                    .catch(() => undefined);
            }
            const label = [city, country].filter(Boolean).join(", ") || (u.location || "").trim() || null;
            return {
                ...u,
                city,
                country,
                countryCode: g?.countryCode || null,
                locationLabel: label,
                lastActiveAt: u.lastLoginAt,
                resumes: u._count.resumes,
            };
        });
        return { users: rows, total, take, skip };
    });
    /** Suspend / re-activate a user. Suspending also signs them out everywhere (session epoch bump). */
    app.patch("/users/:id/status", async (request, reply) => {
        const admin = (0, adminAuth_1.adminOf)(request);
        const { id } = zod_1.z.object({ id: zod_1.z.string().min(1).max(64) }).parse(request.params);
        const body = zod_1.z.object({ status: zod_1.z.enum(["ACTIVE", "SUSPENDED"]) }).safeParse(request.body);
        if (!body.success)
            return reply.code(400).send({ error: "Status must be ACTIVE or SUSPENDED" });
        if (id === admin.id)
            return reply.code(400).send({ error: "You cannot change your own account here" });
        const target = await prisma_1.prisma.user.findUnique({ where: { id }, select: { id: true, role: true, status: true, email: true } });
        if (!target)
            return reply.code(404).send({ error: "User not found" });
        if (target.role === "admin")
            return reply.code(403).send({ error: "Admin accounts cannot be suspended" });
        if (target.status === "DELETED")
            return reply.code(409).send({ error: "This account was deleted" });
        const next = body.data.status;
        const user = await prisma_1.prisma.user.update({
            where: { id },
            data: next === "SUSPENDED"
                ? { status: "SUSPENDED", suspendedAt: new Date(), sessionEpoch: { increment: 1 } }
                : { status: "ACTIVE", suspendedAt: null },
            select: { id: true, status: true, suspendedAt: true },
        });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, adminAudit_1.auditAdmin)(request, next === "SUSPENDED" ? "user.suspend" : "user.activate", "user", id, { email: target.email, from: target.status });
        return { user };
    });
    /** Change a user's billing plan (FREE / PRO), e.g. a manual upgrade before payments are live. */
    app.patch("/users/:id/plan", async (request, reply) => {
        const { id } = zod_1.z.object({ id: zod_1.z.string().min(1).max(64) }).parse(request.params);
        const body = zod_1.z.object({ plan: zod_1.z.enum(["FREE", "PRO"]) }).safeParse(request.body);
        if (!body.success)
            return reply.code(400).send({ error: "Plan must be FREE or PRO" });
        const target = await prisma_1.prisma.user.findUnique({ where: { id }, select: { id: true, plan: true, email: true, status: true } });
        if (!target)
            return reply.code(404).send({ error: "User not found" });
        if (target.status === "DELETED")
            return reply.code(409).send({ error: "This account was deleted" });
        const user = await prisma_1.prisma.user.update({ where: { id }, data: { plan: body.data.plan }, select: { id: true, plan: true } });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, adminAudit_1.auditAdmin)(request, "user.plan", "user", id, { email: target.email, from: target.plan, to: body.data.plan });
        return { user };
    });
    /**
     * BUG-801 / v2: remove a user account. Default is a soft delete (status DELETED, signed out, hidden from lists,
     * restorable by support). ?permanent=true removes the account and its data for good. Admin accounts are protected.
     */
    app.delete("/users/:id", async (request, reply) => {
        const admin = (0, adminAuth_1.adminOf)(request);
        const parsed = zod_1.z.object({ id: zod_1.z.string().min(1).max(64) }).safeParse(request.params);
        if (!parsed.success)
            return reply.code(400).send({ error: "Invalid user id" });
        const { permanent } = zod_1.z.object({ permanent: zod_1.z.enum(["true", "false"]).optional() }).parse(request.query);
        const { id } = parsed.data;
        if (id === admin.id)
            return reply.code(400).send({ error: "You cannot delete your own account here" });
        const target = await prisma_1.prisma.user.findUnique({ where: { id }, select: { id: true, role: true, email: true, status: true } });
        if (!target)
            return reply.code(404).send({ error: "User not found" });
        if (target.role === "admin")
            return reply.code(403).send({ error: "Admin accounts cannot be deleted" });
        if (permanent === "true") {
            await prisma_1.prisma.user.delete({ where: { id } });
            // The audio job log keeps counts only: drop who ran the jobs.
            await prisma_1.prisma.audioJob.updateMany({ where: { userId: id }, data: { userId: null, userEmail: null } }).catch(() => undefined);
        }
        else {
            await prisma_1.prisma.user.update({
                where: { id },
                data: { status: "DELETED", deletedAt: new Date(), sessionEpoch: { increment: 1 } },
            });
        }
        // BUG-1736: the signing key and certificate (name + email) go with the account (made again if it is restored).
        await (0, pdfSign_1.deleteSigningKeys)(id).catch((err) => request.log.warn({ err: String(err).slice(0, 120) }, "signing key cleanup failed"));
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, adminAudit_1.auditAdmin)(request, permanent === "true" ? "user.delete.permanent" : "user.delete", "user", id, { email: target.email, from: target.status });
        request.log.info({ deletedUserId: id, admin: admin.email, permanent: permanent === "true" }, "user deleted by admin");
        return { ok: true, permanent: permanent === "true" };
    });
    app.get("/templates", async () => {
        const rows = await prisma_1.prisma.landingTemplate.findMany({ orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }] });
        return { templates: rows.map(mapLanding), departments: DEPARTMENTS };
    });
    app.post("/templates", async (request, reply) => {
        const admin = (0, adminAuth_1.adminOf)(request);
        const parts = request.parts();
        const fields = {};
        let pdfBuf = null;
        let pdfName = "template.pdf";
        let previewBuf = null;
        let previewName = "preview.png";
        for await (const part of parts) {
            if (part.type === "file") {
                const buf = await part.toBuffer();
                if (part.fieldname === "pdf") {
                    pdfBuf = buf;
                    pdfName = part.filename || pdfName;
                }
                else if (part.fieldname === "preview") {
                    previewBuf = buf;
                    previewName = part.filename || previewName;
                }
            }
            else {
                fields[part.fieldname] = String(part.value ?? "");
            }
        }
        if (!pdfBuf || pdfBuf.length === 0) {
            return reply.code(400).send({ error: "PDF file is required" });
        }
        const pdfError = (0, uploads_1.rejectUpload)("pdf", pdfBuf);
        if (pdfError)
            return reply.code(400).send({ error: pdfError });
        if (previewBuf && previewBuf.length > 0) {
            const previewError = (0, uploads_1.rejectUpload)("preview", previewBuf);
            if (previewError)
                return reply.code(400).send({ error: previewError });
        }
        const meta = zod_1.z
            .object({
            name: zod_1.z.string().min(1),
            blurb: zod_1.z.string().optional(),
            department: zod_1.z.string().min(1),
            layoutKey: zod_1.z.string().optional(),
            accentColor: zod_1.z.string().optional(),
            fontFamily: zod_1.z.string().optional(),
            hasPhoto: zod_1.z.enum(["true", "false"]).optional(),
            columns: zod_1.z.enum(["single", "double"]).optional(),
            sortOrder: zod_1.z.string().optional(),
        })
            .parse(fields);
        const pdfPath = (0, uploads_1.saveUpload)("pdfs", pdfName.endsWith(".pdf") ? pdfName : `${pdfName}.pdf`, pdfBuf);
        let previewPath;
        if (previewBuf && previewBuf.length > 0) {
            previewPath = (0, uploads_1.saveUpload)("previews", previewName, previewBuf);
        }
        else {
            previewPath = (0, uploads_1.writePlaceholderPreview)({
                name: meta.name,
                department: meta.department,
                accent: meta.accentColor || "#1c2b42",
                hasPhoto: meta.hasPhoto !== "false",
                columns: meta.columns || "double",
            });
        }
        const row = await prisma_1.prisma.landingTemplate.create({
            data: {
                name: meta.name,
                blurb: meta.blurb || `${meta.department} template`,
                department: meta.department,
                layoutKey: meta.layoutKey || "high-performer",
                accentColor: meta.accentColor || "#1c2b42",
                fontFamily: meta.fontFamily || "Lato",
                hasPhoto: meta.hasPhoto !== "false",
                columns: meta.columns || "double",
                pdfPath,
                previewPath,
                sortOrder: Number(meta.sortOrder || 0) || 0,
                isActive: true,
            },
        });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, redis_1.cacheDelPrefix)(exports.LANDING_TEMPLATES_CACHE_PREFIX);
        request.log.info({ templateId: row.id, department: row.department, admin: admin.email }, "landing template uploaded");
        await (0, adminAudit_1.auditAdmin)(request, "template.upload", "landing-template", row.id, { name: row.name, department: row.department });
        return { template: mapLanding(row) };
    });
    app.patch("/templates/:id", async (request, reply) => {
        const admin = (0, adminAuth_1.adminOf)(request);
        const { id } = zod_1.z.object({ id: zod_1.z.string() }).parse(request.params);
        const body = zod_1.z
            .object({
            name: zod_1.z.string().optional(),
            blurb: zod_1.z.string().optional(),
            department: zod_1.z.string().optional(),
            layoutKey: zod_1.z.string().optional(),
            accentColor: zod_1.z.string().optional(),
            fontFamily: zod_1.z.string().optional(),
            hasPhoto: zod_1.z.boolean().optional(),
            columns: zod_1.z.enum(["single", "double"]).optional(),
            isActive: zod_1.z.boolean().optional(),
            sortOrder: zod_1.z.number().optional(),
        })
            .parse(request.body);
        // BUG-802: an unknown id is a 404, not a Prisma P2025 500 with a source path.
        const existing = await prisma_1.prisma.landingTemplate.findUnique({ where: { id }, select: { id: true } });
        if (!existing)
            return reply.code(404).send({ error: "Template not found" });
        const row = await prisma_1.prisma.landingTemplate.update({ where: { id }, data: body });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, redis_1.cacheDelPrefix)(exports.LANDING_TEMPLATES_CACHE_PREFIX);
        request.log.info({ templateId: id, admin: admin.email }, "landing template updated");
        await (0, adminAudit_1.auditAdmin)(request, "template.landing.update", "landing-template", id, body);
        return { template: mapLanding(row) };
    });
    app.delete("/templates/:id", async (request, reply) => {
        const admin = (0, adminAuth_1.adminOf)(request);
        const { id } = zod_1.z.object({ id: zod_1.z.string() }).parse(request.params);
        const existing = await prisma_1.prisma.landingTemplate.findUnique({ where: { id }, select: { id: true } });
        if (!existing)
            return reply.code(404).send({ error: "Template not found" });
        await prisma_1.prisma.landingTemplate.delete({ where: { id } });
        await (0, redis_1.cacheDel)("admin:stats:v1");
        await (0, redis_1.cacheDelPrefix)(exports.LANDING_TEMPLATES_CACHE_PREFIX);
        request.log.info({ templateId: id, admin: admin.email }, "landing template deleted");
        await (0, adminAudit_1.auditAdmin)(request, "template.landing.delete", "landing-template", id);
        return { ok: true };
    });
}
/** Public landing templates (cached) */
async function landingTemplateRoutes(app) {
    app.get("/landing-templates", async (request) => {
        const q = zod_1.z
            .object({
            photo: zod_1.z.enum(["all", "photo", "none"]).optional(),
            columns: zod_1.z.enum(["all", "single", "double"]).optional(),
            department: zod_1.z.string().optional(),
        })
            .parse(request.query);
        const cacheKey = `${exports.LANDING_TEMPLATES_CACHE_PREFIX}:${q.photo || "all"}:${q.columns || "all"}:${q.department || "all"}`;
        const cached = await (0, redis_1.cacheGet)(cacheKey);
        if (cached)
            return cached;
        const where = { isActive: true };
        if (q.photo === "photo")
            where.hasPhoto = true;
        if (q.photo === "none")
            where.hasPhoto = false;
        if (q.columns === "single" || q.columns === "double")
            where.columns = q.columns;
        if (q.department)
            where.department = q.department;
        const rows = await prisma_1.prisma.landingTemplate.findMany({
            where,
            orderBy: [{ sortOrder: "asc" }, { createdAt: "desc" }],
        });
        const templates = rows.map((t) => ({
            id: t.id,
            name: t.name,
            blurb: t.blurb || t.department,
            image: (0, uploads_1.publicUploadUrl)(t.previewPath),
            pdfUrl: (0, uploads_1.publicUploadUrl)(t.pdfPath),
            layoutKey: t.layoutKey,
            accentColor: t.accentColor,
            fontFamily: t.fontFamily,
            templateId: `tmpl-landing-${t.id}`,
            department: t.department,
            hasPhoto: t.hasPhoto,
            columns: t.columns,
        }));
        // Fallback to empty — frontend merges static catalog if needed
        const payload = { templates };
        await (0, redis_1.cacheSet)(cacheKey, payload, env_1.env.redisTtlSeconds);
        request.log.debug({ count: templates.length, filters: q }, "landing templates listed");
        return payload;
    });
}
