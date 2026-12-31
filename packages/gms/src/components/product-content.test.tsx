import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it } from "vitest";
import type { ProductKind, ProductValues } from "../products";
import { ProductContentView } from "./product-content";

afterEach(cleanup);

function show(kind: ProductKind, values: ProductValues) {
  render(<ProductContentView content={{ kind, values }} />);
}

/** Label and printed value of every row, in page order. */
function printed() {
  return screen
    .queryAllByRole("term")
    .map((term) => [term.textContent, term.nextElementSibling?.textContent]);
}

const MAX = "Normal maximum temperature (°C)";
const EXTREME = "Historical number of extreme 3-day wet spells";

describe("ProductContentView values", () => {
  it("prints a zero as a value and leaves out what is blank or missing", () => {
    show("morning", {
      maxTemperature: "0",
      minTemperature: "   ",
      summary: "",
    });
    expect(printed()).toEqual([["Maximum temperature (°C)", "0"]]);
  });

  it("leaves out a chance of rain that was not given", () => {
    show("evening", { rainChance: "Not given", day1RainChance: "Low" });
    expect(printed()).toEqual([["Chance of rain", "Low"]]);
  });

  it("keeps the minus sign of a negative value", () => {
    show("morning", { minTemperature: "-1" });
    expect(printed()).toEqual([["Minimum temperature (°C)", "-1"]]);
  });

  it.each([
    ["0", "31", "0 to 31"],
    ["28", "0", "28 to 0"],
    ["28", "", "28"],
    ["", "31", "up to 31"],
  ])("reads the range %j to %j as %s", (low, high, text) => {
    show("climate-bulletin", {
      tempMaxRangeMin: low,
      tempMaxRangeMax: high,
    });
    expect(printed()).toEqual([[MAX, text]]);
  });

  it.each([
    ["0", "up to 2"],
    ["0.0", "up to 2"],
    ["", "up to 2"],
    ["0.5", "0.5 to 2"],
    ["1", "1 to 2"],
  ])("reads a count from %j where zero means 'up to'", (low, text) => {
    show("climate-bulletin", {
      extremeSpellsMin: low,
      extremeSpellsMax: "2",
    });
    expect(printed()).toEqual([[EXTREME, text]]);
  });

  it("keeps the date and time of a midnight issue together", () => {
    show("morning", { issuedAt: "2027-01-01T00:00" });
    expect(printed()).toEqual([
      ["Issue date and time (Grenada)", "2027-01-01 00:00"],
    ]);
  });

  it("shows a marine wind through its summary, with no bare numbers", () => {
    show("marine-forecast", {
      windSpeedMin: "0",
      windGust: "25",
      waveHeightMax: "2",
      wind: "Variable, calm to 10 kt",
    });
    expect(printed()).toEqual([["Wind summary", "Variable, calm to 10 kt"]]);
  });
});
