import { expect, it } from "vitest";
import { keepRules } from "@/lib/rule-write";

const RULES = ["Rest is too short"];
const shown = { message: "", rules: RULES, status: "error" as const };

it("keeps the shown rules on a refusal without its own, and on nothing else", () => {
  const away = { message: "Try again.", status: "error" as const };
  expect(keepRules(shown, away)).toEqual({ ...away, rules: RULES });
  const fresh = { ...away, rules: ["Too many days"] };
  expect(keepRules(shown, fresh)).toBe(fresh);
  const done = { message: "Sent.", status: "done" as const };
  expect(keepRules(shown, done)).toBe(done);
});
