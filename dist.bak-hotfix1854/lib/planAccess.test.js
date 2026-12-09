"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = __importDefault(require("node:test"));
const planAccess_1 = require("./planAccess");
const templates_1 = require("../shared/templates");
(0, node_test_1.default)("premium catalog ids are rejected for a free user", () => {
    const premium = (0, templates_1.generateTemplates)().find((t) => t.isPremium);
    strict_1.default.ok(premium);
    strict_1.default.equal((0, planAccess_1.isPremiumTemplate)(premium.id), true);
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { templateId: premium.id }), "This template is on the Pro plan.");
    strict_1.default.equal((0, planAccess_1.planSaveError)("admin", { sections: [] }, { templateId: premium.id }), null);
});
(0, node_test_1.default)("a free user cannot add a Custom Title section", () => {
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { content: { sections: [{ type: "custom" }] } }), "Custom Title is a Pro section.");
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [{ type: "custom" }] }, { content: { sections: [{ type: "custom" }] } }), null);
});
(0, node_test_1.default)("BUG-1516: the starter template (New / Blank resume) is Free, so a Free user can create a resume", () => {
    const starter = (0, templates_1.generateTemplates)().find((t) => t.id === "tmpl-devops-high-performer");
    strict_1.default.ok(starter, "starter template exists");
    strict_1.default.equal(starter.isPremium, false);
    strict_1.default.equal((0, planAccess_1.isPremiumTemplate)("tmpl-devops-high-performer"), false);
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { templateId: "tmpl-devops-high-performer", content: { sections: [] } }), null);
    // There must always be Free templates left.
    strict_1.default.ok((0, templates_1.generateTemplates)().filter((t) => !t.isPremium).length > 50);
});
(0, node_test_1.default)("Pro accounts (role pro or billing plan PRO) may use Pro templates and Custom sections", () => {
    const premium = (0, templates_1.generateTemplates)().find((t) => t.isPremium);
    strict_1.default.equal((0, planAccess_1.planSaveError)("pro", { sections: [] }, { templateId: premium.id }), null);
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { templateId: premium.id }, "PRO"), null);
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { content: { sections: [{ type: "custom" }] } }, "PRO"), null);
    strict_1.default.equal((0, planAccess_1.planSaveError)("user", { sections: [] }, { templateId: premium.id }, "FREE"), "This template is on the Pro plan.");
});
