import test from "node:test";
import assert from "node:assert/strict";
import { z } from "zod";
import "./zodMessages";
import { publicError } from "./httpErrors";

const msg = (schema: z.ZodTypeAny, v: unknown) => {
  const r = schema.safeParse(v);
  assert.equal(r.success, false);
  return r.error!.issues[0].message;
};

// BUG-1630: snapshot of the copy users see
test("friendly zod defaults", () => {
  assert.equal(msg(z.object({ a: z.string() }), {}), "Required");
  assert.equal(msg(z.string(), 5), "Must be text");
  assert.equal(msg(z.number().int(), 1.5), "Must be a whole number");
  assert.equal(msg(z.string().min(1), ""), "Required");
  assert.equal(msg(z.string().min(8), "abc"), "Must be at least 8 characters");
  assert.equal(msg(z.string().max(3), "abcd"), "Must be at most 3 characters");
  assert.equal(msg(z.number().max(10), 11), "Must be at most 10");
  assert.equal(msg(z.array(z.string()).min(1), []), "Add at least one item");
  assert.equal(msg(z.string().email(), "x"), "Enter a valid email");
  assert.equal(msg(z.string().url(), "x"), "Enter a valid URL");
  assert.equal(msg(z.enum(["a", "b"]), "c"), "Choose one of: a, b");
  assert.equal(msg(z.object({}).strict(), { zz: 1 }), "Unknown field: zz");
});

test("custom messages are kept, values never echoed", () => {
  assert.equal(msg(z.string().min(8, "Use 8+ characters"), "a"), "Use 8+ characters");
  const custom = z.string().superRefine((_v, ctx) => ctx.addIssue({ code: "custom", message: "Nope" }));
  assert.equal(msg(custom, "x"), "Nope");
  const r = z.object({ content: z.string() }).safeParse({ content: { secret: "s3cr3t" } });
  const body = publicError(r.error);
  assert.equal(body.body.message, "content: Must be text");
  assert.ok(!JSON.stringify(body).includes("s3cr3t"));
});
