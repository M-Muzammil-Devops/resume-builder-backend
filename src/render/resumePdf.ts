/**
 * Slim backend (Phase 2): the resume PDF render flow, shared by the API (local fallback, a fresh
 * Chrome per export exactly as before) and the renderer service (one shared Chrome, a fresh
 * browser context per job). Moved out of routes/export.ts without changing a step: same viewport,
 * same font embedding, same link rewrite, margin, watermark and page.pdf() options.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import type { Page } from "puppeteer-core";
import { PrintRenderError } from "../lib/exportFormats";
import { originOf } from "../lib/urls";
import { fontBase64 } from "./fonts";

export type PageSize = "A4" | "US Letter";

/** One resume render. The token is the 2-minute print JWT; it never goes in the URL. */
export type ResumeRenderJob = {
  /** Internal print view URL (PRINT_BASE_URL/print/<id>). Never reaches the PDF. */
  printUrl: string;
  token: string;
  pageSize: PageSize;
  watermark: string | null;
  marginMm: number;
  /** Public site origin that replaces the internal origin in links ("" = drop the link). */
  publicOrigin: string;
};

export type RenderLog = { info: (o: unknown, m: string) => void };

/** Anything that opens a page: a Browser (local fallback) or a BrowserContext (renderer service). */
export type PageTarget = { newPage(): Promise<Page> };

/** Scale that keeps a full-width page inside an extra outer margin. */
export function marginScale(pageSize: PageSize, marginMm: number): number {
  if (!marginMm) return 1;
  const widthMm = pageSize === "US Letter" ? 215.9 : 210;
  return Math.max(0.1, Math.min(1, (widthMm - 2 * marginMm) / widthMm));
}

/** Renders one resume to PDF bytes (not yet stamped; the API stamps the CVotter metadata). */
export async function renderResumePdf(target: PageTarget, job: ResumeRenderJob, log: RenderLog): Promise<Uint8Array> {
  const { printUrl, token, pageSize, watermark, marginMm, publicOrigin } = job;
  const page = await target.newPage();
  await page.evaluateOnNewDocument((printToken: string) => {
    Object.defineProperty(window, "__RB_PRINT_TOKEN__", { value: printToken, configurable: false });
  }, token);
  const width = pageSize === "US Letter" ? 816 : 794;
  await page.setViewport({ width, height: 1123, deviceScaleFactor: 2 });
  await page.setRequestInterception(true);
  page.on("request", (req) => {
    const url = req.url();
    if (url.includes("fonts.googleapis.com") || url.includes("fonts.gstatic.com")) {
      void req.abort();
      return;
    }
    void req.continue();
  });
  // BUG-705: keep the print page console so a failed render is explained in the logs.
  const pageLog: string[] = [];
  page.on("console", (msg) => {
    if (pageLog.length < 50) pageLog.push(`[${msg.type()}] ${msg.text()}`.slice(0, 500));
  });
  page.on("pageerror", (err) => {
    if (pageLog.length < 50) pageLog.push(`[pageerror] ${err instanceof Error ? err.message : String(err)}`.slice(0, 500));
  });
  page.on("requestfailed", (req) => {
    if (pageLog.length < 50) pageLog.push(`[requestfailed] ${req.url().split("?")[0]} ${req.failure()?.errorText || ""}`);
  });
  const nav = await page.goto(printUrl, { waitUntil: "domcontentloaded", timeout: 45000 });
  if (nav && !nav.ok()) {
    throw new PrintRenderError(`The print view returned HTTP ${nav.status()}.`, pageLog);
  }
  try {
    await page.waitForSelector("[data-print-ready], [data-print-error]", { timeout: 20000 });
  } catch {
    throw new PrintRenderError("The print view did not finish loading in time.", pageLog);
  }
  const printError = await page.evaluate(
    () => document.querySelector("[data-print-error]")?.getAttribute("data-print-error") || null
  );
  if (printError) {
    throw new PrintRenderError(`The print view could not load the resume: ${printError}`, pageLog);
  }
  const rootFont = await page.evaluate(() => {
    const root = document.querySelector(".resume-page") || document.querySelector("[data-print-ready]");
    return root ? getComputedStyle(root).fontFamily : "Raleway";
  });
  const familyFiles: Record<string, [string, string]> = {
    Arimo: ["Arimo-Regular.ttf", "Arimo-Bold.ttf"],
    Bitter: ["Bitter-Regular.ttf", "Bitter-Bold.ttf"],
    Chivo: ["Chivo-Regular.ttf", "Chivo-Bold.ttf"],
    "Exo 2": ["Exo2-Regular.ttf", "Exo2-Bold.ttf"],
    Gelasio: ["Gelasio-Regular.ttf", "Gelasio-Bold.ttf"],
    Lato: ["Lato-Regular.ttf", "Lato-Bold.ttf"],
    Montserrat: ["Montserrat-Regular.ttf", "Montserrat-Bold.ttf"],
    Oswald: ["Oswald-Regular.ttf", "Oswald-Bold.ttf"],
    Raleway: ["Raleway-Regular.ttf", "Raleway-Bold.ttf"],
    Rubik: ["Rubik-Regular.ttf", "Rubik-Bold.ttf"],
    Tinos: ["Tinos-Regular.ttf", "Tinos-Bold.ttf"],
    Volkhov: ["Volkhov-Regular.ttf", "Volkhov-Bold.ttf"],
  };
  const picked =
    Object.keys(familyFiles).find((name) => rootFont.toLowerCase().includes(name.toLowerCase())) ||
    "Raleway";
  const [regularName, boldName] = familyFiles[picked];
  const regular = fontBase64(regularName);
  const bold = fontBase64(boldName) || regular;
  log.info({ picked, regularBytes: regular?.length || 0, ignored: regularName + "/" + boldName }, "pdf font embed");
  const emojiFile = path.join(process.env.SystemRoot || "C:\\Windows", "Fonts", "seguiemj.ttf");
  const emoji = existsSync(emojiFile) ? readFileSync(emojiFile).toString("base64") : null;
  if (emoji) {
    await page.evaluate((data: string) => {
      const style = document.createElement("style");
      style.textContent =
        '@font-face { font-family: "RBEmoji"; src: url("data:font/ttf;base64,' +
        data +
        '") format("truetype"); }';
      document.head.appendChild(style);
    }, emoji);
  }
  const applied = await page.evaluate(async (fonts: { regular: string | null; bold: string | null; family: string }) => {
    if (!fonts.regular) return "missing";
    const boldData = fonts.bold || fonts.regular;
    const sheets = document.styleSheets;
    for (let s = 0; s < sheets.length; s += 1) {
      let rules: CSSRuleList | null = null;
      try {
        rules = sheets[s].cssRules;
      } catch {
        rules = null;
      }
      if (!rules) continue;
      for (let i = rules.length - 1; i >= 0; i -= 1) {
        if (rules[i].type === 5) {
          try {
            sheets[s].deleteRule(i);
          } catch {
            /* keep going */
          }
        }
      }
    }
    const style = document.createElement("style");
    const variable = fonts.regular === boldData;
    const faces = variable
      ? '@font-face { font-family: "RBPrint"; src: url("data:font/ttf;base64,' + fonts.regular + '") format("truetype"); font-weight: 100 900; font-style: normal; }' +
        '@font-face { font-family: "' + fonts.family + '"; src: url("data:font/ttf;base64,' + fonts.regular + '") format("truetype"); font-weight: 100 900; font-style: normal; }'
      : '@font-face { font-family: "RBPrint"; src: url("data:font/ttf;base64,' + fonts.regular + '") format("truetype"); font-weight: 400; font-style: normal; }' +
        '@font-face { font-family: "RBPrint"; src: url("data:font/ttf;base64,' + boldData + '") format("truetype"); font-weight: 700; font-style: normal; }' +
        '@font-face { font-family: "' + fonts.family + '"; src: url("data:font/ttf;base64,' + fonts.regular + '") format("truetype"); font-weight: 400; font-style: normal; }' +
        '@font-face { font-family: "' + fonts.family + '"; src: url("data:font/ttf;base64,' + boldData + '") format("truetype"); font-weight: 700; font-style: normal; }';
    style.textContent = faces + '[data-print-ready], [data-print-ready] * { font-family: "RBPrint", "RBEmoji", "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif !important; font-synthesis: none !important; }';
    document.head.appendChild(style);
    const nodes = document.querySelectorAll("[data-print-ready], [data-print-ready] *");
    for (let i = 0; i < nodes.length; i += 1) {
      const node = nodes[i];
      if (node instanceof HTMLElement) node.style.setProperty("font-family", '"RBPrint", "RBEmoji", "Segoe UI Emoji", "Apple Color Emoji", "Noto Color Emoji", sans-serif', "important");
    }
    await document.fonts.load('400 16px "RBPrint"');
    await document.fonts.load('700 16px "RBPrint"');
    if (document.fonts?.ready) await document.fonts.ready;
    const root = document.querySelector("[data-print-ready]");
    return root ? getComputedStyle(root).fontFamily : "none";
  }, { regular, bold, family: picked });
  log.info({ applied }, "pdf font applied");
  await new Promise((r) => setTimeout(r, 300));
  // Never leak the internal render origin: point any same-origin link at the public site instead.
  await page.evaluate(
    (internalOrigin: string, publicOrigin: string) => {
      document.querySelectorAll("a[href]").forEach((a) => {
        const el = a as HTMLAnchorElement;
        const href = el.href || "";
        if (!href.startsWith(internalOrigin)) return;
        if (publicOrigin) el.setAttribute("href", publicOrigin + href.slice(internalOrigin.length));
        else el.removeAttribute("href");
      });
    },
    originOf(printUrl),
    publicOrigin
  );
  if (marginMm > 0) {
    // Constructed stylesheet (CSSOM): allowed by the page's nonce CSP, unlike an injected <style>.
    // page.pdf() scales the page down by marginScale() so the full-width sheet fits inside it.
    await page.evaluate((mm: number) => {
      const sheet = new CSSStyleSheet();
      sheet.replaceSync(`@page { margin: ${mm}mm !important; }`);
      document.adoptedStyleSheets = [...document.adoptedStyleSheets, sheet];
    }, marginMm);
  }
  if (watermark) {
    // position:fixed repeats on every printed page. textContent only: never parsed as HTML.
    await page.evaluate((text: string) => {
      const mark = document.createElement("div");
      mark.setAttribute("data-rb-watermark", "");
      mark.textContent = text;
      mark.style.cssText =
        "position:fixed;left:0;right:0;bottom:4mm;text-align:center;font:600 9px/1.2 Arial,sans-serif;" +
        "letter-spacing:.08em;color:rgba(100,116,139,.7);z-index:2147483647;pointer-events:none;" +
        // The print CSS hides everything outside .resume-page (body * { visibility: hidden }).
        "visibility:visible !important";
      document.body.appendChild(mark);
    }, watermark);
  }
  const pdf = await page.pdf({
    printBackground: true,
    preferCSSPageSize: true,
    scale: marginScale(pageSize, marginMm),
    width: pageSize === "US Letter" ? "8.5in" : "210mm",
    height: pageSize === "US Letter" ? "11in" : "297mm",
    // Margins are drawn by the print view (repeated per page), so the paper colour is full-bleed.
    margin: { top: "0", right: "0", bottom: "0", left: "0" },
  });
  return pdf;
}
