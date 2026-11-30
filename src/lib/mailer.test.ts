import assert from "node:assert/strict";
import { test } from "node:test";
import { addressOf, domainOf, senderAuthIssue } from "./mailer";

test("mailer: addressOf parses display-name and bare forms", () => {
  assert.equal(addressOf('"Resume Builder" <Me@Example.com>'), "me@example.com");
  assert.equal(addressOf("me@example.com"), "me@example.com");
  assert.equal(addressOf("'\"RB\" <a@b.io>'"), "a@b.io");
  assert.equal(domainOf("a@b.io"), "b.io");
  assert.equal(domainOf("nope"), "");
});

test("mailer: custom domain via Gmail without Google SPF is flagged", () => {
  const issue = senderAuthIssue({ host: "smtp.gmail.com", user: "me@acme.com", from: '"RB" <me@acme.com>', spf: "v=spf1 include:mailgun.org ~all" });
  assert.match(issue || "", /acme\.com SPF does not include _spf\.google\.com/);
  assert.match(senderAuthIssue({ host: "smtp.gmail.com", user: "me@acme.com", from: "me@acme.com", spf: null }) || "", /no SPF record/);
});

test("mailer: custom domain with Google SPF passes", () => {
  assert.equal(senderAuthIssue({ host: "smtp.gmail.com", user: "me@acme.com", from: "me@acme.com", spf: "v=spf1 include:_spf.google.com ~all" }), null);
});

test("mailer: Gmail From must match the Gmail user", () => {
  assert.equal(senderAuthIssue({ host: "smtp.gmail.com", user: "rb@gmail.com", from: '"RB" <rb@gmail.com>', spf: null }), null);
  assert.match(senderAuthIssue({ host: "smtp.gmail.com", user: "rb@gmail.com", from: "other@gmail.com", spf: null }) || "", /verified alias/);
});

test("mailer: non-Google relays are not SPF-checked; missing From is flagged", () => {
  assert.equal(senderAuthIssue({ host: "smtp.mailgun.org", user: "postmaster@acme.com", from: "no-reply@acme.com", spf: null }), null);
  assert.match(senderAuthIssue({ host: "smtp.gmail.com", user: "", from: "Resume Builder", spf: null }) || "", /no valid email/);
});
