import { existsSync, readFileSync } from "node:fs";
import path from "node:path";

/**
 * Folder with the print fonts (the frontend's public/fonts).
 * FONTS_DIR wins (containers mount the fonts at a fixed path). The default is the frontend checkout
 * next to the backend: the API runs from ~/resume-builder-backend, so this is
 * ~/resume-builder-frontend/public/fonts. (The old "../frontend/public/fonts" never existed on the
 * server, so no font was embedded and the print view's own web fonts were used.)
 */
export function fontsDir(): string {
  return path.resolve(process.env.FONTS_DIR || path.resolve(process.cwd(), "../resume-builder-frontend/public/fonts"));
}

/** Bundled print font (base64) for the resume PDF, or null when the file is not there. */
export function fontBase64(fileName: string): string | null {
  if (path.basename(fileName) !== fileName) return null; // a plain file name only
  const bundled = path.join(fontsDir(), fileName);
  if (!existsSync(bundled)) return null;
  return readFileSync(bundled).toString("base64");
}
