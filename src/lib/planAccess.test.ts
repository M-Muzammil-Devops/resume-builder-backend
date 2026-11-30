import assert from "node:assert/strict";
import test from "node:test";
import { isPremiumTemplate, planSaveError } from "./planAccess";
import { generateTemplates } from "../shared/templates";

test("premium catalog ids are rejected for a free user", () => {
  const premium = generateTemplates().find((t) => t.isPremium);
  assert.ok(premium);
  assert.equal(isPremiumTemplate(premium.id), true);
  assert.equal(
    planSaveError("user", { sections: [] }, { templateId: premium.id }),
    "This template is on the Pro plan."
  );
  assert.equal(planSaveError("admin", { sections: [] }, { templateId: premium.id }), null);
});

test("a free user cannot add a Custom Title section", () => {
  assert.equal(
    planSaveError("user", { sections: [] }, { content: { sections: [{ type: "custom" }] } }),
    "Custom Title is a Pro section."
  );
  assert.equal(
    planSaveError("user", { sections: [{ type: "custom" }] }, { content: { sections: [{ type: "custom" }] } }),
    null
  );
});

test("BUG-1516: the starter template (New / Blank resume) is Free, so a Free user can create a resume", () => {
  const starter = generateTemplates().find((t) => t.id === "tmpl-devops-high-performer");
  assert.ok(starter, "starter template exists");
  assert.equal(starter.isPremium, false);
  assert.equal(isPremiumTemplate("tmpl-devops-high-performer"), false);
  assert.equal(planSaveError("user", { sections: [] }, { templateId: "tmpl-devops-high-performer", content: { sections: [] } }), null);
  // There must always be Free templates left.
  assert.ok(generateTemplates().filter((t) => !t.isPremium).length > 50);
});

test("Pro accounts (role pro or billing plan PRO) may use Pro templates and Custom sections", () => {
  const premium = generateTemplates().find((t) => t.isPremium)!;
  assert.equal(planSaveError("pro", { sections: [] }, { templateId: premium.id }), null);
  assert.equal(planSaveError("user", { sections: [] }, { templateId: premium.id }, "PRO"), null);
  assert.equal(planSaveError("user", { sections: [] }, { content: { sections: [{ type: "custom" }] } }, "PRO"), null);
  assert.equal(planSaveError("user", { sections: [] }, { templateId: premium.id }, "FREE"), "This template is on the Pro plan.");
});
