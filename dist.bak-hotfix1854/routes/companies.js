"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.companyRoutes = companyRoutes;
const zod_1 = require("zod");
function logoForDomain(domain, clearbitLogo) {
    const d = domain.replace(/^https?:\/\//, "").replace(/\/.*$/, "").toLowerCase();
    // Prefer Google favicons — Clearbit logo CDN often fails in browsers.
    if (clearbitLogo)
        return clearbitLogo;
    return `https://www.google.com/s2/favicons?domain=${encodeURIComponent(d)}&sz=128`;
}
async function companyRoutes(app) {
    app.get("/companies/suggest", async (request, reply) => {
        const { q } = zod_1.z
            .object({ q: zod_1.z.string().min(1).max(80) })
            .parse(request.query);
        const query = q.trim();
        if (query.length < 2)
            return { companies: [] };
        try {
            const url = `https://autocomplete.clearbit.com/v1/companies/suggest?query=${encodeURIComponent(query)}`;
            const res = await fetch(url, {
                headers: { Accept: "application/json" },
            });
            if (!res.ok) {
                request.log.warn({ status: res.status }, "Clearbit suggest failed");
                return reply.code(200).send({ companies: [] });
            }
            const data = (await res.json());
            const companies = (Array.isArray(data) ? data : [])
                .filter((c) => c.name && c.domain)
                .slice(0, 10)
                .map((c) => ({
                name: c.name,
                domain: c.domain.toLowerCase(),
                logo: logoForDomain(c.domain, c.logo),
            }));
            return { companies };
        }
        catch (err) {
            request.log.warn({ err }, "Company suggest error");
            return { companies: [] };
        }
    });
}
