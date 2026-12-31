import { expect, it } from "vitest";
import { formatDate } from "./types";

it.each([
  ["2026-12-31", "31 Dec 2026"],
  ["2026-12-31T02:30:00Z", "30 Dec 2026"],
  ["2026-12-31T04:00:00Z", "31 Dec 2026"],
  ["soon", ""],
  [null, ""],
])("writes %s as %s", (value, day) => {
  expect(formatDate(value)).toBe(day);
});
