import test from "node:test";
import assert from "node:assert/strict";
import { DEFAULT_EXPORT_SETTINGS, exportLimitFor, exportLimitMessage, normalizeExportSettings, startOfUtcMonth } from "./exportSettings";

test("stored export settings merge over the defaults", () => {
  assert.deepEqual(normalizeExportSettings(null), DEFAULT_EXPORT_SETTINGS);
  const s = normalizeExportSettings({ watermarkFree: true, maxExports: { free: 5 } });
  assert.equal(s.watermarkFree, true);
  assert.deepEqual(s.maxExports, { free: 5, pro: 0 });
  assert.equal(s.defaultPageSize, "A4");
  // Invalid values never break exports.
  assert.deepEqual(normalizeExportSettings({ marginMm: 999 }), DEFAULT_EXPORT_SETTINGS);
});

test("export limits per plan", () => {
  const s = normalizeExportSettings({ maxExports: { free: 3, pro: 50 } });
  assert.equal(exportLimitFor(s, "user"), 3);
  assert.equal(exportLimitFor(s, "pro"), 50);
  assert.equal(exportLimitFor(s, "admin"), 0);
  assert.equal(startOfUtcMonth(new Date("2026-11-24T10:00:00Z")).toISOString(), "2026-11-01T00:00:00.000Z");
});

test("BUG-1887 the default Free limit is 4 PDF exports per calendar month; Pro and Admin are unaffected", () => {
  assert.deepEqual(DEFAULT_EXPORT_SETTINGS.maxExports, { free: 4, pro: 0 });
  const s = normalizeExportSettings(null);
  assert.equal(exportLimitFor(s, "user", "FREE"), 4);
  assert.equal(exportLimitFor(s, "user", null), 4);
  assert.equal(exportLimitMessage(exportLimitFor(s, "user", "FREE")), "You have reached this month's limit of 4 PDF downloads on your plan.");
  assert.equal(exportLimitFor(s, "user", "PRO"), 0);
  assert.equal(exportLimitFor(s, "pro", null), 0);
  assert.equal(exportLimitFor(s, "admin", null), 0);
  // An admin who stored a value keeps it (0 = unlimited stays possible).
  assert.equal(exportLimitFor(normalizeExportSettings({ maxExports: { free: 0 } }), "user", "FREE"), 0);
  assert.equal(exportLimitFor(normalizeExportSettings({ maxExports: { free: 9 } }), "user", "FREE"), 9);
  // The cap counts from the first day of the UTC month, so it resets by itself.
  assert.equal(startOfUtcMonth(new Date("2026-12-31T23:59:59Z")).toISOString(), "2026-12-01T00:00:00.000Z");
  assert.equal(startOfUtcMonth(new Date("2027-01-01T00:00:00Z")).toISOString(), "2027-01-01T00:00:00.000Z");
});
