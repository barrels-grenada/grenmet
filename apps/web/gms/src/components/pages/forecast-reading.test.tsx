import type { ProductValues } from "@barrelsgd/gms/products";
import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { ForecastReading } from "./forecast-reading";

const helpers = {
  windGust: "91.17",
  waveHeightMax: "92.18",
  tide1Height: "93.19",
  day1WindSpeedMin: "94.21",
  day1WaveHeightMax: "95.22",
};

function texts(row: Element, selector: string) {
  return Array.from(row.querySelectorAll(selector), (cell) => cell.textContent);
}

describe("ForecastReading", () => {
  it("keeps the forecaster's lines, facts and four dated rows as issued", () => {
    const values: ProductValues = {
      ...helpers,
      summary: "Clear at first.\nCloud later.\n\nA shower on the hills.",
      maxTemperature: "31.5",
      minTemperature: "23.00",
      rainChance: "Medium",
      wind: "ESE to SE 14–24 mph, gusts 34 mph",
      seaState: "Moderate; waves 6–8 ft",
      highTides: "05:18 and 17:32",
      lowTides: "11:01 and 23:46",
      sunrise: "06:18",
      sunset: "5:49",
      word: "Drizzle",
      definition: "Very small drops of rain.",
    };
    const days = ["Mon 21 Dec", "Tue 22 Dec", "Wed 23 Dec", "Thu 24 Dec"].map(
      (day) => day.replaceAll(" ", "\u00a0")
    );
    days.forEach((_, index) => {
      const prefix = `day${index + 1}`;
      values[`${prefix}Date`] = `2026-12-${21 + index}`;
      values[`${prefix}Weather`] = `Showers after ${index + 1} p.m.`;
      values[`${prefix}Max`] = `31.${index}`;
      values[`${prefix}Min`] = `24.${index}`;
      values[`${prefix}Wind`] = `East 1${index}–24 mph`;
      values[`${prefix}SeaState`] = `Moderate; waves ${index + 2}–6 ft`;
      values[`${prefix}RainChance`] = index % 2 ? "Low" : "High";
    });
    const { container } = render(
      <ForecastReading kind="evening" values={values} />
    );
    expect(container.querySelector("p")?.textContent).toBe(values.summary);
    expect(texts(container, "section:first-child > dl dd")).toEqual([
      `${values.maxTemperature}\u00a0°C`,
      `${values.minTemperature}\u00a0°C`,
      values.rainChance,
      values.wind,
      values.seaState,
      values.highTides,
      values.lowTides,
      values.sunrise,
      values.sunset,
    ]);
    const rows = container.querySelectorAll("tbody tr");
    const cards = container.querySelectorAll("li");
    expect(rows).toHaveLength(4);
    expect(cards).toHaveLength(4);
    rows.forEach((row, index) => {
      const prefix = `day${index + 1}`;
      const expected = [
        days[index],
        values[`${prefix}Weather`],
        `${values[`${prefix}Max`]}\u00a0°C`,
        `${values[`${prefix}Min`]}\u00a0°C`,
        values[`${prefix}Wind`],
        values[`${prefix}SeaState`],
        values[`${prefix}RainChance`],
      ];
      expect(texts(row, "td")).toEqual(expected);
      expect(texts(cards.item(index), "dd")).toEqual(expected);
    });
    expect(texts(container, "th")).toEqual([
      "Day",
      "Weather",
      "High",
      "Low",
      "Wind",
      "Sea",
      "Chance of rain",
    ]);
    expect(
      texts(container, "section:last-child > dl dt, section:last-child > dl dd")
    ).toEqual([values.word, values.definition]);
    for (const number of Object.values(helpers)) {
      expect(container.textContent).not.toContain(number);
    }
  });

  it("leaves out undated days, empty facts and incomplete sections", () => {
    const { container } = render(
      <ForecastReading
        kind="morning"
        values={{
          summary: "Fair.",
          day1Weather: "No date",
          word: "Mist",
          definition: " ",
          advisories: '{"items":[]}',
        }}
      />
    );
    expect(screen.getByText("Today and tonight")).toBeVisible();
    expect(screen.queryByText("The next days")).toBeNull();
    expect(screen.queryByText("Word of the day")).toBeNull();
    expect(screen.queryByText("What to watch when this was issued")).toBeNull();
    expect(container.querySelector("dl")).toBeNull();
  });

  it("never fills gaps with helper numbers", () => {
    const { container } = render(
      <ForecastReading
        kind="midday"
        values={{
          ...helpers,
          wind: " ",
          day1Date: "2026-12-21",
          day1SeaState: " ",
        }}
      />
    );
    expect(screen.getByText("This afternoon and tonight")).toBeVisible();
    expect(container.querySelector("section:first-child > dl")).toBeNull();
    expect(texts(container, "td")).toEqual([
      "Mon\u00a021\u00a0Dec",
      "—",
      "—",
      "—",
      "—",
      "—",
      "—",
    ]);
    for (const number of Object.values(helpers)) {
      expect(container.textContent).not.toContain(number);
    }
  });

  it("lists each past advisory once and links to current alerts", () => {
    const item = { title: "High seas", impacts: "Waves on the road." };
    const advisories = JSON.stringify({ items: [item, item] });
    render(<ForecastReading kind="morning" values={{ advisories }} />);
    expect(
      screen.getByText("What to watch when this was issued")
    ).toBeVisible();
    expect(screen.getByText("High seas: Waves on the road.")).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Alerts in effect now" })
    ).toHaveAttribute("href", "/alerts");
  });
});
