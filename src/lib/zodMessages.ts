import { z } from "zod";

/**
 * BUG-1630: zod 4 changed its default issue text ("Required" became "Invalid input: expected
 * string, received undefined"), and that text reaches users through httpErrors / auth. This
 * global error map restores short, friendly copy. zod only uses it when a schema gives no
 * message of its own, so custom messages (password policy, etc.) are unchanged. Values are
 * never echoed.
 */
type Issue = z.core.$ZodRawIssue;

const KIND: Record<string, string> = { string: "text", number: "a number", int: "a whole number", boolean: "true or false", array: "a list", object: "an object", date: "a date", bigint: "a number" };

function unit(origin: unknown, n: number) {
  if (origin === "string") return `${n} character${n === 1 ? "" : "s"}`;
  if (origin === "array" || origin === "set") return `${n} item${n === 1 ? "" : "s"}`;
  if (origin === "file") return `${n} bytes`;
  return String(n);
}

export function friendlyZodMessage(iss: Issue): string | undefined {
  switch (iss.code) {
    case "invalid_type":
      if (iss.input === undefined || iss.input === null) return "Required";
      return `Must be ${KIND[iss.expected] ?? iss.expected}`;
    case "too_small": {
      const n = Number(iss.minimum);
      if (iss.origin === "string" && n === 1) return "Required";
      if (iss.origin === "array" && n === 1) return "Add at least one item";
      return `Must be ${iss.inclusive === false ? "more than" : "at least"} ${unit(iss.origin, n)}`;
    }
    case "too_big":
      return `Must be ${iss.inclusive === false ? "less than" : "at most"} ${unit(iss.origin, Number(iss.maximum))}`;
    case "invalid_format":
      if (iss.format === "email") return "Enter a valid email";
      if (iss.format === "url") return "Enter a valid URL";
      if (iss.format === "uuid" || iss.format === "cuid" || iss.format === "cuid2") return "Invalid ID";
      if (iss.format === "datetime" || iss.format === "date") return "Enter a valid date";
      return "Invalid format";
    case "invalid_value":
      return iss.values.length && iss.values.length <= 6 ? `Choose one of: ${iss.values.map(String).join(", ")}` : "Choose a valid option";
    case "invalid_union":
      return "Invalid value";
    case "unrecognized_keys":
      return `Unknown field${iss.keys.length === 1 ? "" : "s"}: ${iss.keys.slice(0, 3).join(", ")}`;
    case "not_multiple_of":
      return `Must be a multiple of ${String(iss.divisor)}`;
    default:
      return undefined; // custom issues keep their own message
  }
}

let installed = false;
export function installZodMessages() {
  if (installed) return;
  installed = true;
  z.config({ customError: (iss) => friendlyZodMessage(iss) });
}

installZodMessages();
