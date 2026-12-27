import { expect, it } from "vitest";
import { reportSummary } from "@/lib/report-summary";

it.each([
  ["Low", ["Low"]],
  ["Not given", []],
  ["", []],
])("states the chance of rain %j as %j", (rainChance, shown) => {
  const { facts, shown: keys } = reportSummary("morning", {
    rainChance,
    wind: "E 10 knots",
  });
  expect(
    facts.filter(({ icon }) => icon === "rain").map(({ value }) => value)
  ).toEqual(shown);
  expect(keys.has("rainChance")).toBe(shown.length > 0);
  expect(facts.at(-1)?.label).toBe("Wind");
});
