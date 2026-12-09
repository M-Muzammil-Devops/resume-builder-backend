"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.planSaveDenied = planSaveDenied;
const prisma_1 = require("../prisma");
const planAccess_1 = require("./planAccess");
/**
 * planSaveError() with the account's billing plan: the JWT only carries the role, so a Pro
 * subscriber (role "user", plan PRO) is looked up before a Pro-only template/section is refused.
 */
async function planSaveDenied(user, existingContent, next) {
    const denied = (0, planAccess_1.planSaveError)(user.role, existingContent, next);
    if (!denied)
        return null;
    const account = await prisma_1.prisma.user.findUnique({ where: { id: user.userId }, select: { plan: true } });
    return (0, planAccess_1.planSaveError)(user.role, existingContent, next, account?.plan);
}
