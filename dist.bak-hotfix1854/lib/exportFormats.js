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
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.PrintRenderError = exports.EXPORT_MIME = void 0;
exports.parseExportFormat = parseExportFormat;
exports.loadDocxPhoto = loadDocxPhoto;
exports.docxFromText = docxFromText;
exports.exportErrorBody = exportErrorBody;
const promises_1 = require("node:fs/promises");
const node_path_1 = __importDefault(require("node:path"));
const docx_1 = require("docx");
const samplePhotos_1 = require("./samplePhotos");
exports.EXPORT_MIME = {
    pdf: "application/pdf",
    docx: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
    txt: "text/plain; charset=utf-8",
};
/** Accept ?format= or body.format; default PDF. Unknown values return null (400). */
function parseExportFormat(raw) {
    if (raw === undefined || raw === null || raw === "")
        return "pdf";
    const value = String(raw).trim().toLowerCase();
    if (value === "pdf" || value === "docx" || value === "txt")
        return value;
    return null;
}
function paragraph(line, font) {
    const trimmed = line.trim();
    const heading = /^[A-Z][A-Z0-9\s/&+-]{2,}$/.test(trimmed);
    if (/^https?:\/\/\S+$/i.test(trimmed) || /^mailto:\S+$/i.test(trimmed)) {
        return new docx_1.Paragraph({
            spacing: { after: 80 },
            children: [
                new docx_1.ExternalHyperlink({
                    link: trimmed,
                    children: [new docx_1.TextRun({ text: trimmed, font, style: "Hyperlink" })],
                }),
            ],
        });
    }
    return new docx_1.Paragraph({
        spacing: { after: heading ? 120 : 60 },
        children: [new docx_1.TextRun({ text: line || " ", bold: heading, font, size: heading ? 24 : 21 })],
    });
}
function photoParagraph(photo) {
    if (!photo)
        return [];
    return [
        new docx_1.Paragraph({
            alignment: docx_1.AlignmentType.LEFT,
            spacing: { after: 120 },
            children: [new docx_1.ImageRun({ type: "png", data: photo.data, transformation: { width: photo.width, height: photo.height } })],
        }),
    ];
}
/** Locations of the frontend public folder that holds /templates/photos/<id>.webp. */
function samplePhotoPaths(url) {
    const rel = url.replace(/^\//, "");
    const dirs = [process.env.FRONTEND_PUBLIC_DIR, node_path_1.default.resolve(process.cwd(), "..", "resume-builder-frontend", "public")];
    return dirs.filter((d) => Boolean(d)).map((d) => node_path_1.default.join(d, rel));
}
/**
 * BUG-1296: bytes of a header photo (an uploaded data URL or a real sample photo) as a square-cropped PNG
 * of the slot size, or null when it cannot be read. DOCX cannot hold WebP, so everything is re-encoded.
 */
async function loadDocxPhoto(photoUrl, width, height) {
    try {
        let source = null;
        const data = /^data:image\/(?:png|jpe?g|webp);base64,([A-Za-z0-9+/=]+)$/i.exec(photoUrl);
        if (data)
            source = Buffer.from(data[1], "base64");
        else if ((0, samplePhotos_1.isKnownSamplePhoto)(photoUrl)) {
            for (const file of samplePhotoPaths(photoUrl)) {
                try {
                    source = await (0, promises_1.readFile)(file);
                    break;
                }
                catch {
                    /* try the next location */
                }
            }
        }
        if (!source)
            return null;
        const w = Math.max(1, Math.round(width));
        const h = Math.max(1, Math.round(height));
        const sharp = (await Promise.resolve().then(() => __importStar(require("sharp")))).default;
        const png = await sharp(source, { limitInputPixels: 40_000_000 })
            .resize(w * 2, h * 2, { fit: "cover" })
            .png()
            .toBuffer();
        return { data: png, width: w, height: h };
    }
    catch {
        return null;
    }
}
/** Server-side DOCX from the same plain text the TXT export uses. */
async function docxFromText(text, options) {
    const letter = options.pageSize === "US Letter";
    const font = options.fontFamily || "Calibri";
    const file = new docx_1.Document({
        sections: [
            {
                properties: {
                    page: {
                        size: { width: letter ? 12240 : 11906, height: letter ? 15840 : 16838 },
                        margin: { top: 1080, right: 1080, bottom: 1080, left: 1080 },
                    },
                },
                children: [...photoParagraph(options.photo), ...text.split("\n").map((line) => paragraph(line, font))],
            },
        ],
    });
    return docx_1.Packer.toBuffer(file);
}
/** Raised when the print page reports an error or never becomes ready. */
class PrintRenderError extends Error {
    pageLog;
    constructor(message, pageLog) {
        super(message);
        this.pageLog = pageLog;
        this.name = "PrintRenderError";
    }
}
exports.PrintRenderError = PrintRenderError;
/** Public error text for a failed export. Never includes stack traces, paths or tokens. */
function exportErrorBody(err) {
    const message = err instanceof Error ? err.message : "";
    if (/Could not find Chrome|Failed to launch/i.test(message)) {
        return { error: "PDF export failed", message: "The PDF renderer is not available on the server. Contact support." };
    }
    if (err instanceof PrintRenderError) {
        return { error: "PDF export failed", message: err.message };
    }
    return { error: "PDF export failed", message: "The PDF could not be created. Please try again." };
}
