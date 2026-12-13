import type { Browser } from "puppeteer-core";
import { resolveChromeExecutable } from "../lib/chrome";

/** Chrome flags used by every PDF render (resume and letter), local or in the renderer service. */
export const CHROME_ARGS = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"];

/**
 * Launches a headless Chrome the same way the API always has.
 * puppeteer-core bundles no Chrome: the binary comes from PUPPETEER_EXECUTABLE_PATH / CHROME_PATH,
 * else a system Chrome or Chromium (/usr/bin/google-chrome, /usr/bin/chromium, ...), else the
 * puppeteer cache (see lib/chrome.ts).
 */
export async function launchBrowser(resolve: () => string | undefined = resolveChromeExecutable): Promise<Browser> {
  const executablePath = resolve();
  // "Could not find Chrome" is what exportErrorBody turns into the public "renderer is not available" message.
  if (!executablePath) throw new Error("Could not find Chrome: set CHROME_PATH or PUPPETEER_EXECUTABLE_PATH to a Chrome/Chromium binary.");
  const puppeteer = await import("puppeteer-core");
  return puppeteer.default.launch({ headless: true, executablePath, args: CHROME_ARGS });
}
