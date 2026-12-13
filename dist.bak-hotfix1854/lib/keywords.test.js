"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const keywords_1 = require("./keywords");
const JD = `We need engineers with strong requirements of their own.
Nice to have incident response experience.
Tools: Go, C++, CI/CD, Node.js, Java, Rust, C#, Kubernetes.`;
(0, node_test_1.default)("job keywords keep the eight tools and drop filler", () => {
    const words = (0, keywords_1.extractKeywords)(JD);
    for (const skill of ["go", "c++", "ci/cd", "node.js", "java", "rust", "c#", "kubernetes"]) {
        strict_1.default.equal(words.includes(skill), true, skill);
    }
    for (const filler of ["requirements", "strong", "own", "nice", "engineers", "incident", "response"]) {
        strict_1.default.equal(words.includes(filler), false, filler);
    }
});
