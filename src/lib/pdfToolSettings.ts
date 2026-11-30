import { Prisma } from "@prisma/client";
import { prisma } from "../prisma";
import { defaultPdfToolSettings, normalizePdfToolSettings, type PdfToolSettings } from "../shared/pdfTools";

const KEY = "pdfTools";
const TTL_MS = 30_000;
let cache: { at: number; value: PdfToolSettings } | null = null;

export async function getPdfToolSettings(fresh = false): Promise<PdfToolSettings> {
  if (!fresh && cache && Date.now() - cache.at < TTL_MS) return cache.value;
  let raw: unknown = null;
  try {
    raw = (await prisma.appSetting.findUnique({ where: { key: KEY } }))?.value ?? null;
  } catch {
    // Settings table unreachable: defaults keep the tools usable.
    return cache?.value ?? defaultPdfToolSettings();
  }
  const value = normalizePdfToolSettings(raw);
  cache = { at: Date.now(), value };
  return value;
}

export async function savePdfToolSettings(input: unknown): Promise<PdfToolSettings> {
  const clean = normalizePdfToolSettings(input);
  await prisma.appSetting.upsert({
    where: { key: KEY },
    create: { key: KEY, value: clean as unknown as Prisma.InputJsonValue },
    update: { value: clean as unknown as Prisma.InputJsonValue },
  });
  cache = null;
  return getPdfToolSettings(true);
}
