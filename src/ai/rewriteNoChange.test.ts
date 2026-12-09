import test from "node:test";
import assert from "node:assert/strict";
import { sameText } from "./gemini";

test("sameText ignores case, spacing, punctuation and tags", () => {
  assert.equal(sameText("Led a team of 5 engineers.", "led a team of 5 engineers"), true);
  assert.equal(sameText("<p>Built  the API</p>", "Built the API."), true);
  assert.equal(sameText("“Shipped” v2 — on time!", "shipped v2 on time"), true);
});

test("sameText sees a real rewrite as different", () => {
  assert.equal(sameText("Led a team of 5 engineers", "Led 5 engineers to ship v2 early"), false);
  assert.equal(sameText("Built the API", "Built the REST API"), false);
});
