import { expect, it } from "vitest";
import type { ChartPerson } from "./staff-chart";
import { chartRows } from "./staff-chart";

const person = (user_id: string, supervisor_id?: string): ChartPerson => ({
  department_id: "ops",
  name: user_id,
  supervisor_id,
  user_id,
});
const flat = (staff: ChartPerson[]) =>
  chartRows(staff).map(({ depth, person: { name } }) => `${depth} ${name}`);

it("lists each team under its supervisor, in the order given", () => {
  expect(
    flat([person("c", "b"), person("a"), person("b", "a"), person("d", "a")])
  ).toEqual(["0 a", "1 b", "2 c", "1 d"]);
});

it("says when a supervisor is missing or not on the list", () => {
  expect(
    chartRows([person("a"), person("b", "gone")]).map(({ issue }) => issue)
  ).toEqual([
    "No supervisor yet",
    "Their supervisor is not on this staff list",
  ]);
});

it("lists people in a circle once, and those below them", () => {
  const rows = chartRows([
    person("below", "a"),
    person("a", "b"),
    person("b", "a"),
    person("self", "self"),
  ]);
  expect(rows.map(({ person: { name } }) => name).sort()).toEqual([
    "a",
    "b",
    "below",
    "self",
  ]);
  expect(rows.filter(({ issue }) => issue)).toHaveLength(2);
});

it("does not run out of room on a very long chain", () => {
  const staff = Array.from({ length: 20_000 }, (_, index) =>
    person(String(index), index > 0 ? String(index - 1) : undefined)
  );
  expect(chartRows(staff).at(-1)?.depth).toBe(19_999);
});
