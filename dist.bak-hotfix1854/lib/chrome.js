"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.resolveChromeExecutable = resolveChromeExecutable;
const node_fs_1 = __importDefault(require("node:fs"));
const node_path_1 = __importDefault(require("node:path"));
const node_os_1 = __importDefault(require("node:os"));
/** Resolve a Chrome/Chromium binary for Puppeteer PDF export. */
function resolveChromeExecutable() {
    const fromEnv = process.env.PUPPETEER_EXECUTABLE_PATH || process.env.CHROME_PATH;
    if (fromEnv && node_fs_1.default.existsSync(fromEnv))
        return fromEnv;
    const home = node_os_1.default.homedir();
    const localAppData = process.env.LOCALAPPDATA || node_path_1.default.join(home, "AppData", "Local");
    const programFiles = process.env.PROGRAMFILES || "C:\\Program Files";
    const programFilesX86 = process.env["PROGRAMFILES(X86)"] || "C:\\Program Files (x86)";
    const candidates = [
        // Windows: Google Chrome / Edge
        node_path_1.default.join(programFiles, "Google", "Chrome", "Application", "chrome.exe"),
        node_path_1.default.join(programFilesX86, "Google", "Chrome", "Application", "chrome.exe"),
        node_path_1.default.join(localAppData, "Google", "Chrome", "Application", "chrome.exe"),
        node_path_1.default.join(programFiles, "Microsoft", "Edge", "Application", "msedge.exe"),
        node_path_1.default.join(programFilesX86, "Microsoft", "Edge", "Application", "msedge.exe"),
        // macOS
        "/Applications/Google Chrome.app/Contents/MacOS/Google Chrome",
        "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge",
        "/Applications/Chromium.app/Contents/MacOS/Chromium",
        // Linux
        "/usr/bin/google-chrome",
        "/usr/bin/google-chrome-stable",
        "/usr/bin/chromium",
        "/usr/bin/chromium-browser",
        "/snap/bin/chromium",
    ];
    for (const p of candidates) {
        try {
            if (node_fs_1.default.existsSync(p))
                return p;
        }
        catch {
            /* skip */
        }
    }
    // Puppeteer cache (default + common Windows paths)
    const cacheRoots = [
        process.env.PUPPETEER_CACHE_DIR,
        node_path_1.default.join(home, ".cache", "puppeteer"),
        node_path_1.default.join(localAppData, "puppeteer"),
        node_path_1.default.join(node_os_1.default.tmpdir(), "puppeteer"),
    ].filter(Boolean);
    for (const root of cacheRoots) {
        const chromeDir = node_path_1.default.join(root, "chrome");
        if (!node_fs_1.default.existsSync(chromeDir))
            continue;
        try {
            const versions = node_fs_1.default.readdirSync(chromeDir);
            for (const ver of versions) {
                const win = node_path_1.default.join(chromeDir, ver, "chrome-win64", "chrome.exe");
                const mac = node_path_1.default.join(chromeDir, ver, "chrome-mac-x64", "Google Chrome for Testing.app", "Contents", "MacOS", "Google Chrome for Testing");
                const linux = node_path_1.default.join(chromeDir, ver, "chrome-linux64", "chrome");
                for (const p of [win, mac, linux]) {
                    if (node_fs_1.default.existsSync(p))
                        return p;
                }
            }
        }
        catch {
            /* skip */
        }
    }
    // Also scan PUPPETEER default cache under TEMP (Cursor sandbox, etc.)
    try {
        const temp = node_os_1.default.tmpdir();
        const sandbox = node_path_1.default.join(temp, "cursor-sandbox-cache");
        if (node_fs_1.default.existsSync(sandbox)) {
            for (const hash of node_fs_1.default.readdirSync(sandbox)) {
                const chromeDir = node_path_1.default.join(sandbox, hash, "puppeteer", "chrome");
                if (!node_fs_1.default.existsSync(chromeDir))
                    continue;
                for (const ver of node_fs_1.default.readdirSync(chromeDir)) {
                    const win = node_path_1.default.join(chromeDir, ver, "chrome-win64", "chrome.exe");
                    if (node_fs_1.default.existsSync(win))
                        return win;
                }
            }
        }
    }
    catch {
        /* skip */
    }
    return undefined;
}
