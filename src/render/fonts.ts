import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/** Bundled print font (base64) for the resume PDF, or null when the file is not there. */
export function fontBase64(fileName: string): string | null {
  const bundled = path.resolve(process.cwd(), "../frontend/public/fonts", fileName);
  if (!existsSync(bundled)) return null;
  return readFileSync(bundled).toString("base64");
}
