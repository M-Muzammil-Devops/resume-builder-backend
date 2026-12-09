"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.isPremiumTemplate = isPremiumTemplate;
exports.planSaveError = planSaveError;
const templates_1 = require("../shared/templates");
const premiumIds = new Set((0, templates_1.generateTemplates)().filter((t) => t.isPremium).map((t) => t.id));
function isPremiumTemplate(templateId) {
    return premiumIds.has(templateId);
}
function sectionsOf(content) {
    if (!content || typeof content !== "object")
        return [];
    const sections = content.sections;
    return Array.isArray(sections) ? sections : [];
}
/** Free accounts cannot save a PRO template or add a new Custom Title section. */
function planSaveError(role, existingContent, next, billingPlan) {
    // Admins and Pro accounts (role "pro" or billing plan PRO) may use every template and section.
    if (role === "admin" || role === "pro" || billingPlan === "PRO")
        return null;
    if (next.templateId && isPremiumTemplate(next.templateId)) {
        return "This template is on the Pro plan.";
    }
    if (!next.content)
        return null;
    const hadCustom = sectionsOf(existingContent).some((s) => s.type === "custom");
    const hasCustom = sectionsOf(next.content).some((s) => s.type === "custom");
    if (hasCustom && !hadCustom)
        return "Custom Title is a Pro section.";
    return null;
}
