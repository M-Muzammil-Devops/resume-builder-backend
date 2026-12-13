"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADMIN_ROLE = void 0;
exports.isAdminRole = isAdminRole;
exports.adminGuard = adminGuard;
exports.adminOf = adminOf;
exports.hasAdminAccess = hasAdminAccess;
const prisma_1 = require("../prisma");
const adminAccess_1 = require("./adminAccess");
exports.ADMIN_ROLE = "admin";
function isAdminRole(role) {
    return role === exports.ADMIN_ROLE;
}
const PERMISSION_LABEL = {
    canRead: "read",
    canWrite: "write",
    canDelete: "delete",
    canBilling: "billing",
    canSystem: "system",
    superAdmin: "Super Admin",
};
/**
 * Router-level guard for the /admin API. It runs as an onRequest hook on the whole
 * admin plugin, so no admin handler can run without a valid, non-revoked session
 * whose user currently has admin access in the database (the JWT role claim is
 * not trusted on its own): an owner (role "admin") or an active Manage Team member.
 * Each request is then checked against the member's Read / Write / Delete / Billing / System permissions.
 */
function adminGuard(app) {
    return async function adminGuardHook(request, reply) {
        await app.authenticate(request, reply);
        if (reply.sent)
            return reply;
        const user = await prisma_1.prisma.user.findUnique({
            where: { id: request.user.userId },
            select: { id: true, email: true, role: true, name: true, status: true },
        });
        const access = user && user.status === "ACTIVE" ? await (0, adminAccess_1.adminAccessFor)(user) : null;
        if (!user || !access) {
            request.log.warn({ userId: request.user.userId }, "admin access denied");
            return reply.code(403).send({ error: "Admin access required" });
        }
        const missing = (0, adminAccess_1.allowed)(access, (0, adminAccess_1.permissionFor)(request.method, request.routeOptions?.url || request.url));
        if (missing) {
            request.log.warn({ userId: user.id, missing, url: request.url }, "admin permission denied");
            return reply
                .code(403)
                .send({ error: `Your team role does not include ${PERMISSION_LABEL[missing] || missing} access.`, code: "PERMISSION_DENIED" });
        }
        request.adminUser = { id: user.id, email: user.email, role: user.role, name: user.name };
        request.adminAccess = access;
    };
}
/** The admin resolved by adminGuard. Throws if a route was mounted outside the guard. */
function adminOf(request) {
    if (!request.adminUser)
        throw new Error("admin route mounted without adminGuard");
    return request.adminUser;
}
/** True when the user may open the admin console (owner or active/invited team member). */
async function hasAdminAccess(user) {
    if (user.status && user.status !== "ACTIVE")
        return false;
    return Boolean(await (0, adminAccess_1.adminAccessFor)(user));
}
