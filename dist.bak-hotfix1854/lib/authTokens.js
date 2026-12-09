"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.issueAuthToken = issueAuthToken;
exports.consumeAuthToken = consumeAuthToken;
exports.recentAuthToken = recentAuthToken;
exports.invalidateAuthTokens = invalidateAuthTokens;
exports.issueRefreshToken = issueRefreshToken;
exports.revokeUserSessions = revokeUserSessions;
exports.revokeRefreshToken = revokeRefreshToken;
exports.revokeAccessJti = revokeAccessJti;
exports.accessJtiRevoked = accessJtiRevoked;
const crypto_1 = require("crypto");
const prisma_1 = require("../prisma");
const redis_1 = require("./redis");
function hashToken(token) {
    return (0, crypto_1.createHash)("sha256").update(token).digest("hex");
}
/** How many unused verify links stay valid at once (BUG-1407). */
const VERIFY_LINKS_KEPT = 5;
async function issueAuthToken(userId, purpose, hours) {
    if (purpose === "verify") {
        // BUG-1407: a new verify email must not kill the link in an earlier one (emails arrive late,
        // land in spam or get threaded). Keep the newest few unused links; all die once one is used.
        await prisma_1.prisma.authToken.deleteMany({
            where: { userId, purpose, OR: [{ usedAt: { not: null } }, { expiresAt: { lt: new Date() } }] },
        });
        const keep = await prisma_1.prisma.authToken.findMany({
            where: { userId, purpose, usedAt: null },
            orderBy: { createdAt: "desc" },
            select: { id: true },
            take: VERIFY_LINKS_KEPT - 1,
        });
        await prisma_1.prisma.authToken.deleteMany({
            where: { userId, purpose, usedAt: null, id: { notIn: keep.map((row) => row.id) } },
        });
    }
    else {
        // A newer reset link replaces the older one.
        await prisma_1.prisma.authToken.deleteMany({ where: { userId, purpose, usedAt: null } });
    }
    const token = (0, crypto_1.randomBytes)(32).toString("base64url");
    await prisma_1.prisma.authToken.create({
        data: {
            userId,
            purpose,
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + hours * 60 * 60 * 1000),
        },
    });
    return token;
}
async function consumeAuthToken(token, purpose) {
    const tokenHash = hashToken(token);
    const row = await prisma_1.prisma.authToken.findUnique({ where: { tokenHash } });
    if (!row || row.purpose !== purpose || row.usedAt || row.expiresAt.getTime() < Date.now()) {
        return null;
    }
    await prisma_1.prisma.authToken.update({
        where: { id: row.id },
        data: { usedAt: new Date() },
    });
    return row;
}
/** True when a token of this purpose was issued for the user within the last `minutes`. */
async function recentAuthToken(userId, purpose, minutes) {
    const row = await prisma_1.prisma.authToken.findFirst({
        where: { userId, purpose, usedAt: null, createdAt: { gt: new Date(Date.now() - minutes * 60 * 1000) } },
        select: { id: true },
    });
    return Boolean(row);
}
/** Mark every unused token of this purpose as used (after a successful verify/reset). */
async function invalidateAuthTokens(userId, purpose) {
    await prisma_1.prisma.authToken.updateMany({ where: { userId, purpose, usedAt: null }, data: { usedAt: new Date() } });
}
async function issueRefreshToken(userId) {
    const token = (0, crypto_1.randomBytes)(32).toString("base64url");
    await prisma_1.prisma.authToken.create({
        data: {
            userId,
            purpose: "refresh",
            tokenHash: hashToken(token),
            expiresAt: new Date(Date.now() + 7 * 24 * 60 * 60 * 1000),
        },
    });
    return token;
}
async function revokeUserSessions(userId) {
    const user = await prisma_1.prisma.user.update({
        where: { id: userId },
        data: { sessionEpoch: { increment: 1 } },
        select: { sessionEpoch: true },
    });
    await prisma_1.prisma.authToken.updateMany({
        where: { userId, purpose: "refresh", usedAt: null },
        data: { usedAt: new Date() },
    });
    return user.sessionEpoch;
}
async function revokeRefreshToken(token) {
    if (!token)
        return;
    await prisma_1.prisma.authToken.updateMany({
        where: { tokenHash: hashToken(token), purpose: "refresh", usedAt: null },
        data: { usedAt: new Date() },
    });
}
const revokedUntil = new Map();
async function revokeAccessJti(jti) {
    if (!jti)
        return;
    revokedUntil.set(jti, Date.now() + 16 * 60 * 1000);
    await (0, redis_1.cacheSet)(`auth:revoked:${jti}`, true, 16 * 60);
}
async function accessJtiRevoked(jti) {
    if (!jti)
        return false;
    const until = revokedUntil.get(jti);
    if (until && until > Date.now())
        return true;
    if (until)
        revokedUntil.delete(jti);
    return Boolean(await (0, redis_1.cacheGet)(`auth:revoked:${jti}`));
}
