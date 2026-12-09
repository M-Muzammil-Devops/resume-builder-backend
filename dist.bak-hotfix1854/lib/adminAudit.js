"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.auditAdmin = auditAdmin;
const client_1 = require("@prisma/client");
const prisma_1 = require("../prisma");
const adminAuth_1 = require("./adminAuth");
/** Records an admin write action. Never throws: an audit failure is logged, not surfaced. */
async function auditAdmin(request, action, targetType, targetId, details) {
    try {
        const admin = (0, adminAuth_1.adminOf)(request);
        await prisma_1.prisma.adminAuditLog.create({
            data: {
                adminId: admin.id,
                adminEmail: admin.email,
                action,
                targetType,
                targetId,
                details: details ? details : client_1.Prisma.JsonNull,
                ip: request.ip || null,
            },
        });
    }
    catch (err) {
        request.log.warn({ err, action, targetType }, "admin audit write failed");
    }
}
