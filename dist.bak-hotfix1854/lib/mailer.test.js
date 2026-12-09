"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const strict_1 = __importDefault(require("node:assert/strict"));
const node_test_1 = require("node:test");
const mailer_1 = require("./mailer");
(0, node_test_1.test)("mailer: addressOf parses display-name and bare forms", () => {
    strict_1.default.equal((0, mailer_1.addressOf)('"Resume Builder" <Me@Example.com>'), "me@example.com");
    strict_1.default.equal((0, mailer_1.addressOf)("me@example.com"), "me@example.com");
    strict_1.default.equal((0, mailer_1.addressOf)("'\"RB\" <a@b.io>'"), "a@b.io");
    strict_1.default.equal((0, mailer_1.domainOf)("a@b.io"), "b.io");
    strict_1.default.equal((0, mailer_1.domainOf)("nope"), "");
});
(0, node_test_1.test)("mailer: custom domain via Gmail without Google SPF is flagged", () => {
    const issue = (0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "me@acme.com", from: '"RB" <me@acme.com>', spf: "v=spf1 include:mailgun.org ~all" });
    strict_1.default.match(issue || "", /acme\.com SPF does not include _spf\.google\.com/);
    strict_1.default.match((0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "me@acme.com", from: "me@acme.com", spf: null }) || "", /no SPF record/);
});
(0, node_test_1.test)("mailer: custom domain with Google SPF passes", () => {
    strict_1.default.equal((0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "me@acme.com", from: "me@acme.com", spf: "v=spf1 include:_spf.google.com ~all" }), null);
});
(0, node_test_1.test)("mailer: Gmail From must match the Gmail user", () => {
    strict_1.default.equal((0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "rb@gmail.com", from: '"RB" <rb@gmail.com>', spf: null }), null);
    strict_1.default.match((0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "rb@gmail.com", from: "other@gmail.com", spf: null }) || "", /verified alias/);
});
(0, node_test_1.test)("mailer: non-Google relays are not SPF-checked; missing From is flagged", () => {
    strict_1.default.equal((0, mailer_1.senderAuthIssue)({ host: "smtp.mailgun.org", user: "postmaster@acme.com", from: "no-reply@acme.com", spf: null }), null);
    strict_1.default.match((0, mailer_1.senderAuthIssue)({ host: "smtp.gmail.com", user: "", from: "Resume Builder", spf: null }) || "", /no valid email/);
});
(0, node_test_1.test)("mailer: Amazon SES relay is valid without an SPF include (DKIM-aligned)", () => {
    strict_1.default.ok(mailer_1.SES_RELAY.test("email-smtp.us-east-2.amazonaws.com"));
    strict_1.default.ok(!mailer_1.SES_RELAY.test("smtp.gmail.com"));
    strict_1.default.equal((0, mailer_1.senderAuthIssue)({ host: "email-smtp.us-east-2.amazonaws.com", user: "AKIAEXAMPLE", from: '"Resume Builder" <noreply@elevatesofts.com>', spf: null }), null);
    strict_1.default.equal((0, mailer_1.senderAuthIssue)({ host: "email-smtp.us-east-2.amazonaws.com", user: "AKIAEXAMPLE", from: "noreply@acme.com", spf: "v=spf1 include:mailgun.org ~all" }), null);
    strict_1.default.match((0, mailer_1.senderAuthIssue)({ host: "email-smtp.us-east-2.amazonaws.com", user: "AKIAEXAMPLE", from: "Resume Builder", spf: null }) || "", /no valid email/);
});
