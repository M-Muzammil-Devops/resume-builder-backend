"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminUserWhere = adminUserWhere;
/** BUG-800: admin user search filters by email or name (case-insensitive). No term = all users. */
function adminUserWhere(raw) {
    const term = (raw || "").trim().slice(0, 200);
    if (!term)
        return { role: "user" };
    return {
        role: "user",
        OR: [
            { email: { contains: term, mode: "insensitive" } },
            { name: { contains: term, mode: "insensitive" } },
        ],
    };
}
