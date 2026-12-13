"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getPdfToolSettings = getPdfToolSettings;
exports.savePdfToolSettings = savePdfToolSettings;
const prisma_1 = require("../prisma");
const pdfTools_1 = require("../shared/pdfTools");
const KEY = "pdfTools";
const TTL_MS = 30_000;
let cache = null;
async function getPdfToolSettings(fresh = false) {
    if (!fresh && cache && Date.now() - cache.at < TTL_MS)
        return cache.value;
    let raw = null;
    try {
        raw = (await prisma_1.prisma.appSetting.findUnique({ where: { key: KEY } }))?.value ?? null;
    }
    catch {
        // Settings table unreachable: defaults keep the tools usable.
        return cache?.value ?? (0, pdfTools_1.defaultPdfToolSettings)();
    }
    const value = (0, pdfTools_1.normalizePdfToolSettings)(raw);
    cache = { at: Date.now(), value };
    return value;
}
async function savePdfToolSettings(input) {
    const clean = (0, pdfTools_1.normalizePdfToolSettings)(input);
    await prisma_1.prisma.appSetting.upsert({
        where: { key: KEY },
        create: { key: KEY, value: clean },
        update: { value: clean },
    });
    cache = null;
    return getPdfToolSettings(true);
}
