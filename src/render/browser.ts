import type { Browser } from "puppeteer";
import { resolveChromeExecutable } from "../lib/chrome";

/** Chrome flags used by every PDF render (resume and letter), local or in the renderer service. */
export const CHROME_ARGS = ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"];

/** Launches a headless Chrome the same way the API always has. */
export async function launchBrowser(): Promise<Browser> {
  const puppeteer = await import("puppeteer");
  const executablePath = resolveChromeExecutable();
  return puppeteer.default.launch({
    headless: true,
    ...(executablePath ? { executablePath } : {}),
    args: CHROME_ARGS,
  });
}
