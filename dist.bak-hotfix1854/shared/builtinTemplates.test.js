"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const node_test_1 = __importDefault(require("node:test"));
const strict_1 = __importDefault(require("node:assert/strict"));
const fs_1 = __importDefault(require("fs"));
const path_1 = __importDefault(require("path"));
const builtinTemplates_1 = require("./builtinTemplates");
(0, node_test_1.default)("built-in template list matches the frontend catalog", (t) => {
    const file = path_1.default.resolve(__dirname, "../../../resume-builder-frontend/src/lib/landingTemplates.ts");
    if (!fs_1.default.existsSync(file))
        return t.skip("frontend checkout not next to the backend");
    const src = fs_1.default.readFileSync(file, "utf8");
    const ids = [...src.matchAll(/^\s{4}id: "([\w-]+)",$/gm)].map((m) => m[1]);
    strict_1.default.deepEqual(ids, builtinTemplates_1.BUILTIN_TEMPLATES.map((x) => x.id));
    for (const tpl of builtinTemplates_1.BUILTIN_TEMPLATES)
        strict_1.default.ok(src.includes(`name: "${tpl.name}"`), tpl.name);
});
(0, node_test_1.default)("maps resume template ids", () => {
    strict_1.default.equal(builtinTemplates_1.BUILTIN_TEMPLATES.length, 12);
    strict_1.default.equal((0, builtinTemplates_1.builtinIdOfTemplateId)("tmpl-landing-tech-hex"), "tech-hex");
    strict_1.default.equal((0, builtinTemplates_1.builtinIdOfTemplateId)("tmpl-devops-classic-0"), null);
});
