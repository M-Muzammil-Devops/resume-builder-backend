"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
/**
 * BUG-200 against the real database: after a password reset every refresh token is
 * revoked and the session epoch moves, so old access tokens fail app.authenticate.
 * Run: npm run test:db   (uses DATABASE_URL; creates and deletes one throwaway user)
 */
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const prisma_1 = require("../prisma");
const authTokens_1 = require("../lib/authTokens");
(0, node_test_1.default)("BUG-200 reset revokes refresh tokens and bumps the session epoch", { skip: !process.env.DATABASE_URL }, async () => {
    const user = await prisma_1.prisma.user.create({
        data: { email: `rb-db-test-${Date.now()}@example.invalid`, passwordHash: "x", role: "user" },
    });
    try {
        const before = user.sessionEpoch;
        const refresh = await (0, authTokens_1.issueRefreshToken)(user.id);
        const epoch = await (0, authTokens_1.revokeUserSessions)(user.id);
        strict_1.default.equal(epoch, before + 1, "old access tokens carry the old epoch and get 401");
        strict_1.default.equal(await (0, authTokens_1.consumeAuthToken)(refresh, "refresh"), null, "old refresh token gets 401");
    }
    finally {
        await prisma_1.prisma.user.delete({ where: { id: user.id } });
        await prisma_1.prisma.$disconnect();
    }
});
