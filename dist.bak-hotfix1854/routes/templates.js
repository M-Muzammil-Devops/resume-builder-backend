"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.templateRoutes = templateRoutes;
const shared_1 = require("../shared");
const prisma_1 = require("../prisma");
const planAccess_1 = require("../lib/planAccess");
async function templateRoutes(app) {
    app.get("/templates", async (request) => {
        const { department } = request.query;
        try {
            const rows = await prisma_1.prisma.template.findMany({
                where: department ? { department } : undefined,
                orderBy: { name: "asc" },
            });
            // One Pro list for the catalog and the save gate (planAccess): the code list wins over a stale DB flag.
            const known = new Set(shared_1.TEMPLATES.map((t) => t.id));
            if (rows.length)
                return { templates: rows.map((r) => (known.has(r.id) ? { ...r, isPremium: (0, planAccess_1.isPremiumTemplate)(r.id) } : r)) };
        }
        catch {
            // DB may be empty before seed
        }
        const templates = department
            ? shared_1.TEMPLATES.filter((t) => t.department === department)
            : shared_1.TEMPLATES;
        return { templates };
    });
}
