import type { FastifyInstance } from "fastify";
import { TEMPLATES } from "../shared";
import { prisma } from "../prisma";
import { isPremiumTemplate } from "../lib/planAccess";

export async function templateRoutes(app: FastifyInstance) {
  app.get("/templates", async (request) => {
    const { department } = request.query as { department?: string };
    try {
      const rows = await prisma.template.findMany({
        where: department ? { department } : undefined,
        orderBy: { name: "asc" },
      });
      // One Pro list for the catalog and the save gate (planAccess): the code list wins over a stale DB flag.
      const known = new Set(TEMPLATES.map((t) => t.id));
      if (rows.length) return { templates: rows.map((r) => (known.has(r.id) ? { ...r, isPremium: isPremiumTemplate(r.id) } : r)) };
    } catch {
      // DB may be empty before seed
    }
    const templates = department
      ? TEMPLATES.filter((t) => t.department === department)
      : TEMPLATES;
    return { templates };
  });
}
