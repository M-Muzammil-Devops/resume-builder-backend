import type { FastifyReply } from "fastify";
import { prisma } from "../prisma";
import { exportPlanOf } from "./exportSettings";

/**
 * CEO rule (2026-12-10): AI (Gemini) is for paid plans only. Free = 0 runs a day, enforced here on the server so no
 * Gemini call is ever made for a Free account. Pro keeps 30 a day, admin 100. The local, rule-based tools stay free.
 */
export type AiTier = "free" | "pro" | "admin";
export const AI_DAILY = { free: 0, pro: 30, admin: 100 } as const;

export async function aiTierOf(userId: string, role?: string): Promise<AiTier> {
  const u = await prisma.user.findUnique({ where: { id: userId }, select: { role: true, plan: true } });
  return exportPlanOf(u?.role ?? role, u?.plan);
}

export const AI_PAID_ONLY_MESSAGE =
  "AI features are part of the Pro plan. Upgrade to use AI tailoring, rewrites and suggestions. Your free tools (ATS checker, rule-based tips) keep working.";

export function aiPaidOnly(reply: FastifyReply) {
  return reply.code(402).send({ error: AI_PAID_ONLY_MESSAGE, code: "AI_PAID_ONLY", upgrade: true, plan: "free", limit: 0, remaining: 0 });
}
