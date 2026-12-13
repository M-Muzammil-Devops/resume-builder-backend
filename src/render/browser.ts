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
const live = new Set<Browser>();

/** Hard-kills every Chrome this process started (shutdown after the drain timeout). */
export function killLiveBrowsers(): number {
  let n = 0;
  for (const b of live) {
    try {
      b.process()?.kill("SIGKILL");
      n++;
    } catch {
      /* already gone */
    }
  }
  live.clear();
  return n;
}

export async function launchBrowser(resolve: () => string | undefined = resolveChromeExecutable): Promise<Browser> {
  const executablePath = resolve();
  // "Could not find Chrome" is what exportErrorBody turns into the public "renderer is not available" message.
  if (!executablePath) throw new Error("Could not find Chrome: set CHROME_PATH or PUPPETEER_EXECUTABLE_PATH to a Chrome/Chromium binary.");
  const puppeteer = await import("puppeteer-core");
  const browser = await puppeteer.default.launch({ headless: true, executablePath, args: CHROME_ARGS });
  live.add(browser);
  browser.once("disconnected", () => live.delete(browser));
  return browser;
}
