"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.pdfFromHtml = pdfFromHtml;
const chrome_1 = require("./chrome");
const pdfMeta_1 = require("./pdfMeta");
/**
 * Batch 2: business-letter PDF from self-contained HTML (no scripts, no network).
 * Uses the same Chrome as the resume PDF export.
 */
async function pdfFromHtml(html, pageSize = "A4") {
    const puppeteer = await Promise.resolve().then(() => __importStar(require("puppeteer")));
    const executablePath = (0, chrome_1.resolveChromeExecutable)();
    const browser = await puppeteer.default.launch({
        headless: true,
        ...(executablePath ? { executablePath } : {}),
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--disable-dev-shm-usage", "--hide-scrollbars"],
    });
    try {
        const page = await browser.newPage();
        await page.setJavaScriptEnabled(false);
        await page.setRequestInterception(true);
        // Only the inline document itself; nothing can be fetched.
        page.on("request", (req) => (req.url().startsWith("data:") || req.url() === "about:blank" ? req.continue() : req.abort()));
        await page.setContent(html, { waitUntil: "load", timeout: 20000 });
        const pdf = await page.pdf({
            printBackground: true,
            preferCSSPageSize: true,
            width: pageSize === "US Letter" ? "8.5in" : "210mm",
            height: pageSize === "US Letter" ? "11in" : "297mm",
        });
        return (0, pdfMeta_1.stampCvotterMeta)(pdf);
    }
    finally {
        await browser.close();
    }
}
