"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
const prisma_1 = require("../prisma");
const resumeContent_1 = require("../lib/resumeContent");
const sanitizeHtml_1 = require("../lib/sanitizeHtml");
async function main() {
    const rows = await prisma_1.prisma.resume.findMany({ select: { id: true, content: true } });
    let changed = 0;
    for (const row of rows) {
        const next = (0, resumeContent_1.cleanResumeValue)((0, sanitizeHtml_1.sanitizeValue)(row.content));
        if (JSON.stringify(next) === JSON.stringify(row.content))
            continue;
        await prisma_1.prisma.resume.update({ where: { id: row.id }, data: { content: next } });
        changed += 1;
    }
    console.log(`Sanitized ${changed} of ${rows.length} resumes.`);
}
main()
    .catch((err) => {
    console.error(err instanceof Error ? err.message : err);
    process.exit(1);
})
    .finally(async () => {
    await prisma_1.prisma.$disconnect();
});
