import assert from "node:assert/strict";
import test from "node:test";

process.env.JWT_SECRET ||= "test-secret-test-secret-test-secret-0123456789";
process.env.TURNSTILE_SECRET_KEY = "test-turnstile-secret";

// eslint-disable-next-line @typescript-eslint/no-require-imports
const g = require("./pdfGuest") as typeof import("./pdfGuest");

test("guest mode is off unless BOTH the flag and the Turnstile secret are set", () => {
  delete process.env.PDF_GUEST_ENABLED;
  assert.equal(g.guestCfg().enabled, false);
  process.env.PDF_GUEST_ENABLED = "1";
  assert.equal(g.guestCfg().enabled, true);
  const saved = process.env.TURNSTILE_SECRET_KEY;
  process.env.TURNSTILE_SECRET_KEY = "";
  assert.equal(g.guestCfg().enabled, false, "no secret = closed");
  process.env.TURNSTILE_SECRET_KEY = saved;
  delete process.env.PDF_GUEST_ENABLED;
});

test("defaults: 3 per device, more per IP, 10 MB, 5 files", () => {
  const c = g.guestCfg();
  assert.equal(c.dailyDevice, 3);
  assert.ok(c.dailyIp > c.dailyDevice);
  assert.equal(c.maxMb, 10);
  assert.equal(c.maxFilesMulti, 5);
  process.env.PDF_GUEST_DAILY_DEVICE = "999999";
  assert.equal(g.guestCfg().dailyDevice, 3, "out-of-range falls back");
  delete process.env.PDF_GUEST_DAILY_DEVICE;
});

test("device cookie: a signed id is accepted, a forged or edited one is not", () => {
  const signed = g.signDeviceId("abcDEF123456_-xyz");
  assert.equal(g.readDeviceCookie(`a=1; ${g.DEVICE_COOKIE}=${signed}; b=2`), "abcDEF123456_-xyz");
  assert.equal(g.readDeviceCookie(`${g.DEVICE_COOKIE}=abcDEF123456_-xyz.AAAA`), null);
  assert.equal(g.readDeviceCookie(`${g.DEVICE_COOKIE}=other123456789.${signed.split(".")[1]}`), null);
  assert.equal(g.readDeviceCookie(`${g.DEVICE_COOKIE}=nodot`), null);
  assert.equal(g.readDeviceCookie(undefined), null);
});

test("hashes are stable, short and never the raw value", () => {
  assert.equal(g.hashIp("1.2.3.4"), g.hashIp("1.2.3.4"));
  assert.notEqual(g.hashIp("1.2.3.4"), g.hashIp("1.2.3.5"));
  assert.ok(!g.hashIp("1.2.3.4").includes("1.2.3.4"));
  assert.equal(g.hashIp("x").length, 32);
});

test("grant: valid, expired, tampered, wrong shape", () => {
  const t = g.signGrant({ eventId: "ev1", tool: "unlock", deviceHash: "dh" }, 1_000_000);
  assert.deepEqual(
    (({ e, t: tool, d }) => ({ e, tool, d }))(g.verifyGrant(t, 1_000_000)!),
    { e: "ev1", tool: "unlock", d: "dh" }
  );
  assert.equal(g.verifyGrant(t, 1_000_000 + 11 * 60_000), null, "expired after 10 minutes");
  const [b, sig] = t.split(".");
  const evil = Buffer.from(JSON.stringify({ e: "ev2", t: "unlock", d: "dh", x: 9_999_999_999 })).toString("base64url");
  assert.equal(g.verifyGrant(`${evil}.${sig}`, 1_000_000), null);
  assert.equal(g.verifyGrant(`${b}.${sig.slice(1)}x`, 1_000_000), null);
  assert.equal(g.verifyGrant("garbage", 1_000_000), null);
  assert.equal(g.verifyGrant(undefined), null);
});

const okJson = (j: unknown, status = 200) => (async () => new Response(JSON.stringify(j), { status })) as unknown as typeof fetch;

test("Turnstile: success, rejection, wrong hostname/action, network error, missing token", async () => {
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "1.1.1.1", okJson({ success: true, hostname: "cvotter.com", action: "pdf-guest" })), { ok: true });
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "1.1.1.1", okJson({ success: false })), { ok: false, reason: "invalid" });
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "", okJson({ success: true, hostname: "evil.example", action: "pdf-guest" })), { ok: false, reason: "invalid" });
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "", okJson({ success: true, hostname: "cvotter.com", action: "login" })), { ok: false, reason: "invalid" });
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "", okJson({}, 500)), { ok: false, reason: "unavailable" });
  assert.deepEqual(await g.verifyTurnstile("t".repeat(20), "", (async () => { throw new Error("net"); }) as unknown as typeof fetch), { ok: false, reason: "unavailable" });
  assert.deepEqual(await g.verifyTurnstile(undefined, ""), { ok: false, reason: "missing" });
  assert.deepEqual(await g.verifyTurnstile("short", ""), { ok: false, reason: "missing" });
});

test("Turnstile request carries the secret, the token and the visitor IP (and nothing from the file)", async () => {
  let body = "";
  const f = (async (_u: string, init: RequestInit) => {
    body = String(init.body);
    return new Response(JSON.stringify({ success: true }), { status: 200 });
  }) as unknown as typeof fetch;
  await g.verifyTurnstile("tok".repeat(10), "9.9.9.9", f);
  const p = new URLSearchParams(body);
  assert.equal(p.get("secret"), "test-turnstile-secret");
  assert.equal(p.get("response"), "tok".repeat(10));
  assert.equal(p.get("remoteip"), "9.9.9.9");
});

test("quota summary: the tighter of device and IP wins", () => {
  const c = g.guestCfg();
  assert.equal(g.summarize(0, 0, c).remaining, 3);
  assert.equal(g.summarize(2, 2, c).remaining, 1);
  assert.equal(g.summarize(3, 3, c).remaining, 0);
  assert.equal(g.summarize(0, c.dailyIp, c).remaining, 0, "IP cap reached even if this device is fresh");
});

test("server-job cap: guests hold at most N converter slots and give them back", () => {
  const c = g.guestCfg().maxServerJobs;
  const held = Array.from({ length: c }, () => g.takeGuestServerSlot());
  assert.ok(held.every(Boolean));
  assert.equal(g.takeGuestServerSlot(), null);
  held[0]!();
  held[0]!(); // double release is harmless
  const again = g.takeGuestServerSlot();
  assert.ok(again);
  assert.equal(g.takeGuestServerSlot(), null);
  again!();
  held.slice(1).forEach((r) => r!());
});
