"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const export_1 = require("../routes/export");
(0, node_test_1.default)("BUG-1104 TXT export separates contact fields", () => {
    const html = (0, export_1.resumeToHtml)({
        sections: [
            {
                id: "header",
                type: "header",
                fullName: "Jane",
                settings: {},
                contact: { phone: "+1-(234)-555-1234", email: "hello@email.com", linkedin: "linkedin.com", location: "City, Country" },
            },
        ],
        leftColumnIds: [],
        rightColumnIds: [],
    }, {}, "Resume");
    const text = (0, export_1.htmlToPlain)(html);
    strict_1.default.match(text, /\+1-\(234\)-555-1234 \| hello@email\.com \| linkedin\.com \| City, Country/);
});
