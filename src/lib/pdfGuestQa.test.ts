import test from "node:test";
import assert from "node:assert/strict";
import { guestEnabledFor, qaAllowed, qaTokenMatches } from "./pdfGuest";
const TOKEN = "q".repeat(32);
const req = (headers: Record<string, string> = {}) => ({ headers }) as never;
function with_env(env: Record<string, string | undefined>, fn: () => void) {
  const old = { ...process.env };
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { fn(); } finally { process.env = old; }
}
test("QA preview: off for everyone without the token; on only for the header; public flag still off", () => {
  with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: undefined, PDF_GUEST_QA_TOKEN: TOKEN }, () => {
    assert.equal(guestEnabledFor(req()), false);
    assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": "wrong" })), false);
    assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": TOKEN })), true);
    assert.equal(guestEnabledFor(req({ cookie: "rb_gqa=forged" })), false);
    assert.equal(qaTokenMatches(TOKEN), true);
    assert.equal(qaTokenMatches("x"), false);
  });
});
test("QA preview: no token configured or no Turnstile secret = never on", () => {
  with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: undefined, PDF_GUEST_QA_TOKEN: undefined }, () => {
    assert.equal(qaAllowed(req({ "x-pdf-guest-qa": "anything" })), false);
    assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": "anything" })), false);
  });
  with_env({ TURNSTILE_SECRET_KEY: undefined, PDF_GUEST_ENABLED: "1", PDF_GUEST_QA_TOKEN: TOKEN }, () => {
    assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": TOKEN })), false);
  });
  with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: "1", PDF_GUEST_QA_TOKEN: undefined }, () => {
    assert.equal(guestEnabledFor(req()), true);
  });
});
