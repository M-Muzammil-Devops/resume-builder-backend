"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.FULL_PERMISSIONS = exports.TEAM_STATUSES = exports.TEAM_ROLES = void 0;
exports.roleDefaults = roleDefaults;
exports.isTeamRole = isTeamRole;
exports.adminAccessFor = adminAccessFor;
exports.permissionFor = permissionFor;
exports.allowed = allowed;
const prisma_1 = require("../prisma");
/** Manage Team roles. SUPER_ADMIN can also manage the team itself. */
exports.TEAM_ROLES = ["SUPER_ADMIN", "OPERATIONS", "SUPPORT", "ANALYST", "CUSTOM"];
exports.TEAM_STATUSES = ["ACTIVE", "INVITED", "DISABLED"];
exports.FULL_PERMISSIONS = { canRead: true, canWrite: true, canDelete: true, canBilling: true, canSystem: true };
/** Default permission set for each role; CUSTOM starts read-only and is set per member. */
function roleDefaults(role) {
    switch (role) {
        case "SUPER_ADMIN":
            return { ...exports.FULL_PERMISSIONS };
        case "OPERATIONS":
            return { canRead: true, canWrite: true, canDelete: true, canBilling: false, canSystem: true };
        case "SUPPORT":
            return { canRead: true, canWrite: true, canDelete: false, canBilling: false, canSystem: false };
        case "ANALYST":
        case "CUSTOM":
        default:
            return { canRead: true, canWrite: false, canDelete: false, canBilling: false, canSystem: false };
    }
}
function isTeamRole(value) {
    return typeof value === "string" && exports.TEAM_ROLES.includes(value);
}
/**
 * Resolves admin console access for a signed-in user, or null when they have none.
 * Owners (role "admin") always get full access. Team members get access through an ACTIVE or
 * INVITED row with their email (an INVITED row turns ACTIVE on first use). A SUPER_ADMIN member
 * always keeps every permission so the team can never be locked out.
 */
async function adminAccessFor(user) {
    if (user.role === "admin") {
        return { ...exports.FULL_PERMISSIONS, source: "owner", role: "SUPER_ADMIN", superAdmin: true, memberId: null };
    }
    let member;
    try {
        member = await prisma_1.prisma.adminTeamMember.findUnique({ where: { email: user.email.toLowerCase() } });
    }
    catch {
        return null;
    }
    if (!member || member.status === "DISABLED")
        return null;
    const role = isTeamRole(member.role) ? member.role : "CUSTOM";
    const superAdmin = role === "SUPER_ADMIN";
    const perms = superAdmin
        ? { ...exports.FULL_PERMISSIONS }
        : {
            canRead: true,
            canWrite: member.canWrite,
            canDelete: member.canDelete,
            canBilling: member.canBilling,
            canSystem: member.canSystem,
        };
    const now = new Date();
    const stale = !member.lastActiveAt || now.getTime() - member.lastActiveAt.getTime() > 5 * 60_000;
    if (member.status === "INVITED" || stale) {
        await prisma_1.prisma.adminTeamMember
            .update({ where: { id: member.id }, data: { status: "ACTIVE", lastActiveAt: now } })
            .catch(() => undefined);
    }
    return { ...perms, source: "team", role, superAdmin, memberId: member.id };
}
/**
 * Permission a request to the /admin API needs, from its method and path (path is after /admin).
 * Billing pages need canBilling; system pages (health, audit log, consents) need canSystem; settings are readable with canRead and
 * changed with canSystem;
 * the team section needs a Super Admin; DELETE needs canDelete, other writes canWrite, reads canRead.
 */
function permissionFor(method, rawPath) {
    const path = rawPath.split("?")[0].replace(/^.*?\/admin(?=\/|$)/, "").replace(/\/+$/, "") || "/";
    if (path === "/me")
        return [];
    const m = method.toUpperCase();
    const write = m !== "GET" && m !== "HEAD" && m !== "OPTIONS";
    const needs = ["canRead"];
    if (path.startsWith("/team"))
        return write ? ["canRead", "superAdmin"] : ["canRead", "canSystem"];
    if (path.startsWith("/billing"))
        needs.push("canBilling");
    // Settings: anyone with console access can read them; changing them is a system action.
    if (path.startsWith("/settings"))
        return write ? ["canRead", "canSystem"] : ["canRead"];
    if (path.startsWith("/health") || path.startsWith("/audit") || path.startsWith("/consents")) {
        needs.push("canSystem");
    }
    if (m === "DELETE")
        needs.push("canDelete");
    else if (write)
        needs.push("canWrite");
    return needs;
}
function allowed(access, needs) {
    for (const need of needs) {
        if (!need)
            continue;
        if (need === "superAdmin") {
            if (!access.superAdmin)
                return need;
        }
        else if (!access[need])
            return need;
    }
    return null;
}
