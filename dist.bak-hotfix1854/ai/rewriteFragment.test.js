"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const improveEngine_1 = require("./improveEngine");
(0, node_test_1.default)("grammar fixes agreement and teh", () => {
    const out = (0, improveEngine_1.rewriteFragment)("We builds the API for teh team", "grammar");
    strict_1.default.match(out, /We build/);
    strict_1.default.match(out, /the team/);
    strict_1.default.equal(out.includes("teh"), false);
    strict_1.default.equal(out.includes("builds"), false);
});
(0, node_test_1.default)("longer does not invent a measured number", () => {
    const out = (0, improveEngine_1.rewriteFragment)("Shipped the release on time", "longer");
    strict_1.default.equal(/\d/.test(out), false);
    strict_1.default.equal(/with a measured/i.test(out), false);
});
(0, node_test_1.default)("improve fixes typos and keeps acronyms", () => {
    const out = (0, improveEngine_1.rewriteFragment)("We builds teh team for QA", "improve");
    strict_1.default.equal(/^delivered\b/i.test(out), false);
    strict_1.default.match(out, /We build/);
    strict_1.default.match(out, /the team/);
    strict_1.default.match(out, /\bQA\b/);
    strict_1.default.equal(out.includes("teh"), false);
    strict_1.default.equal(out.includes("qA"), false);
    strict_1.default.match(out, /[.!?]$/);
});
(0, node_test_1.default)("shorter keeps acronyms and a whole sentence", () => {
    const out = (0, improveEngine_1.rewriteFragment)("QA lead with nine years of experience in test automation.", "shorter");
    strict_1.default.match(out, /QA/);
    strict_1.default.equal(out.includes("qA"), false);
    strict_1.default.match(out, /[.!?]$/);
});
(0, node_test_1.default)("retry variant differs from the first rewrite", () => {
    const first = (0, improveEngine_1.rewriteFragment)("Shipped the release on time", "longer", 0);
    const retry = (0, improveEngine_1.rewriteFragment)("Shipped the release on time", "longer", 1);
    strict_1.default.notEqual(first, retry);
});
