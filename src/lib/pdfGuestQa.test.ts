import test from "node:test";
import assert from "node:assert/strict";
import { guestEnabledFor, qaAllowed, qaTokenMatches, qaExpiresAt, verifyTurnstile, TURNSTILE_TEST_SECRET, TURNSTILE_TEST_SITE_KEY } from "./pdfGuest";
const EXP = new Date(Date.now() + 48 * 3_600_000).toISOString();
const TOKEN = "q".repeat(32);
const req = (headers: Record<string, string> = {}) => ({ headers }) as never;
function with_env(env: Record<string, string | undefined>, fn: () => void) {
  const old = { ...process.env };
  for (const [k, v] of Object.entries(env)) v === undefined ? delete process.env[k] : (process.env[k] = v);
  try { fn(); } finally { process.env = old; }
}
test("QA preview: off for everyone without the token; on only for the header; public flag still off", () => {
  with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: undefined, PDF_GUEST_QA_TOKEN: TOKEN, PDF_GUEST_QA_TOKEN_EXPIRES: EXP }, () => {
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
  with_env({ TURNSTILE_SECRET_KEY: undefined, PDF_GUEST_ENABLED: "1", PDF_GUEST_QA_TOKEN: TOKEN, PDF_GUEST_QA_TOKEN_EXPIRES: EXP }, () => {
    assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": TOKEN })), false);
  });
  with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: "1", PDF_GUEST_QA_TOKEN: undefined }, () => {
    assert.equal(guestEnabledFor(req()), true);
  });
});

test("QA token expires: past, missing or bad expiry = no QA access (fails closed)", () => {
  for (const exp of [undefined, "", "not-a-date", new Date(Date.now() - 1000).toISOString()]) {
    with_env({ TURNSTILE_SECRET_KEY: "s", PDF_GUEST_ENABLED: undefined, PDF_GUEST_QA_TOKEN: TOKEN, PDF_GUEST_QA_TOKEN_EXPIRES: exp }, () => {
      assert.equal(qaAllowed(req({ "x-pdf-guest-qa": TOKEN })), false, String(exp));
      assert.equal(qaTokenMatches(TOKEN), false);
      assert.equal(guestEnabledFor(req({ "x-pdf-guest-qa": TOKEN })), false);
    });
  }
  with_env({ PDF_GUEST_QA_TOKEN: TOKEN, PDF_GUEST_QA_TOKEN_EXPIRES: new Date(Date.now() + 30 * 86_400_000).toISOString() }, () => {
    assert.ok(qaExpiresAt() <= Date.now() + 7 * 86_400_000 + 1000, "expiry is capped at 7 days");
  });
});

function fakeFetch(answer: Record<string, unknown>) {
  const seen: string[] = [];
  const f = (async (_url: string, init: { body: URLSearchParams }) => {
    seen.push(init.body.get("secret") ?? "");
    return new Response(JSON.stringify(answer), { status: 200 });
  }) as unknown as typeof fetch;
  return { f, seen };
}

test("Turnstile test keys: the test secret is used ONLY when the caller proved a valid QA token", async () => {
  const old = { ...process.env };
  Object.assign(process.env, { TURNSTILE_SECRET_KEY: "real-secret", PDF_GUEST_QA_TOKEN: TOKEN, PDF_GUEST_QA_TOKEN_EXPIRES: EXP });
  try {
    // No QA token: real secret, and the real hostname / action checks still apply.
    const a = fakeFetch({ success: true, hostname: "example.com", action: "" });
    assert.deepEqual(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "1.2.3.4", a.f), { ok: false, reason: "invalid" });
    assert.deepEqual(a.seen, ["real-secret"]);
    const b = fakeFetch({ success: true, hostname: "cvotter.com", action: "pdf-guest" });
    assert.deepEqual(await verifyTurnstile("tok-from-widget-123", "1.2.3.4", b.f, { qa: qaAllowed(req({ "x-pdf-guest-qa": "wrong-token-value" })) }), { ok: true });
    assert.deepEqual(b.seen, ["real-secret"], "a wrong QA header never switches to the test secret");
    // Valid QA token: the test secret.
    const c = fakeFetch({ success: true, hostname: "example.com" });
    assert.deepEqual(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "1.2.3.4", c.f, { qa: qaAllowed(req({ "x-pdf-guest-qa": TOKEN })) }), { ok: true });
    assert.deepEqual(c.seen, [TURNSTILE_TEST_SECRET]);
    // Expired token: back to the real secret.
    process.env.PDF_GUEST_QA_TOKEN_EXPIRES = new Date(Date.now() - 1000).toISOString();
    const e = fakeFetch({ success: true, hostname: "example.com" });
    assert.deepEqual(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "1.2.3.4", e.f, { qa: qaAllowed(req({ "x-pdf-guest-qa": TOKEN })) }), { ok: false, reason: "invalid" });
    assert.deepEqual(e.seen, ["real-secret"]);
    // A failed test verification is still a failure.
    const d = fakeFetch({ success: false });
    assert.deepEqual(await verifyTurnstile("XXXX.DUMMY.TOKEN.XXXX", "1.2.3.4", d.f, { qa: true }), { ok: false, reason: "invalid" });
  } finally {
    process.env = old;
  }
  assert.equal(TURNSTILE_TEST_SITE_KEY, "1x00000000000000000000AA");
});

test("Routes wire the test keys to qaAllowed() only (no other path reaches them)", async () => {
  const fs = await import("node:fs");
  const src = fs.readFileSync(require("node:path").join(__dirname, "../routes/pdfGuest.ts"), "utf8");
  assert.match(src, /verifyTurnstile\(turnstileToken, request\.ip, fetch, \{ qa: qaAllowed\(request\) \}\)/);
  assert.match(src, /qaAllowed\(request\) \? \{ qa: .*turnstileSiteKey: TURNSTILE_TEST_SITE_KEY \}/);
  const all = ["routes/pdfTools.ts", "routes/pdfGuest.ts", "lib/pdfGuest.ts"].map((f) => fs.readFileSync(require("node:path").join(__dirname, "..", f), "utf8")).join("\n");
  assert.equal((all.match(/TURNSTILE_TEST_SECRET/g) ?? []).length, 2, "test secret: defined once, used once (inside the qa branch)");
});
