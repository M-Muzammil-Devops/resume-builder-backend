import { prisma } from "../prisma";
import { planSaveError } from "./planAccess";

/**
 * planSaveError() with the account's billing plan: the JWT only carries the role, so a Pro
 * subscriber (role "user", plan PRO) is looked up before a Pro-only template/section is refused.
 */
export async function planSaveDenied(
  user: { userId: string; role?: string },
  existingContent: unknown,
  next: { templateId?: string; content?: unknown }
): Promise<string | null> {
  const denied = planSaveError(user.role, existingContent, next);
  if (!denied) return null;
  const account = await prisma.user.findUnique({ where: { id: user.userId }, select: { plan: true } });
  return planSaveError(user.role, existingContent, next, account?.plan);
}
