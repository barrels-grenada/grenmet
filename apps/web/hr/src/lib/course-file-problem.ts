import type { ZodError } from "zod";

type Issue = ZodError["issues"][number];

const KINDS: Record<string, string> = {
  array: "must be a list",
  boolean: "must be true or false",
  int: "must be a whole number",
  number: "must be a whole number",
  object: "must be an entry in curly brackets",
  string: "must be text in quotes",
};

function valueAt(input: unknown, path: readonly PropertyKey[]): unknown {
  return path.reduce<unknown>(
    (value, key) =>
      value && typeof value === "object"
        ? (value as Record<PropertyKey, unknown>)[key]
        : undefined,
    input
  );
}

function tooMuch(issue: Extract<Issue, { code: "too_big" }>): string {
  if (issue.origin === "string") {
    return `is too long: at most ${issue.maximum} characters`;
  }
  return issue.origin === "array"
    ? `has too many entries: at most ${issue.maximum}`
    : `must be ${issue.maximum} or less`;
}

function tooLittle(issue: Extract<Issue, { code: "too_small" }>): string {
  if (issue.origin === "string") {
    return "is empty";
  }
  return issue.origin === "array"
    ? `needs at least ${issue.minimum} ${issue.minimum === 1 ? "entry" : "entries"}`
    : `must be ${issue.minimum} or more`;
}

function whatIsWrong(issue: Issue, field: string, value: unknown): string {
  if (value === undefined) {
    return "is missing";
  }
  switch (issue.code) {
    case "invalid_type":
      return KINDS[issue.expected] ?? "has the wrong form";
    case "too_big":
      return tooMuch(issue);
    case "too_small":
      return tooLittle(issue);
    case "invalid_format":
      return field.endsWith("_url")
        ? "must be a whole address, starting with https://"
        : "may have only letters, digits, - and _, at most 40";
    case "invalid_union": {
      // A field that may also be null: the first shape is the real one.
      const first = issue.errors[0]?.[0];
      return first
        ? whatIsWrong(first as Issue, field, value)
        : "has the wrong form";
    }
    default:
      return "has the wrong form";
  }
}

/** "In lessons, entry 2: title is missing." Entries are counted from 1, as people do. */
export function courseFileProblem(input: unknown, issue: Issue): string {
  const [list, place, ...rest] = issue.path;
  const wrong = whatIsWrong(
    issue,
    String(issue.path.at(-1) ?? ""),
    valueAt(input, issue.path)
  );
  if (typeof place !== "number") {
    return `${String(list ?? "The file")} ${wrong}.`;
  }
  const field = rest
    .map((part) => (typeof part === "number" ? String(part + 1) : String(part)))
    .join(" ");
  return `In ${String(list)}, entry ${place + 1}: ${field || "it"} ${wrong}.`;
}
