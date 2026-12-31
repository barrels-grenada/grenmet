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

const NOTHING_IN_FORCE = '{"complete":true,"items":[]}';
const UNCONFIRMED =
  "Weather alerts could not be fully confirmed when this forecast was issued.";

function texts(row: Element, selector: string) {
  return Array.from(row.querySelectorAll(selector), (cell) => cell.textContent);
}

describe("ForecastReading", () => {
  it("keeps the forecaster's lines, facts and four dated rows as issued", () => {
    const values: ProductValues = {
      ...helpers,
      advisories: NOTHING_IN_FORCE,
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
    expect(texts(container, "section:first-child > dl dd")).toEqual([
      values.seaState,
      "5:18 a.m. and 5:32 p.m.",
      "11:01 a.m. and 11:46 p.m.",
      "6:18 a.m.",
      "5:49 p.m.",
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

  it("shows no chance of rain for a day where it was not given", () => {
    const { container } = render(
      <ForecastReading
        kind="evening"
        values={{ day1Date: "2026-12-21", day1RainChance: "Not given" }}
      />
    );
    expect(texts(container, "td").at(-1)).toBe("—");
    expect(container.textContent).not.toContain("Not given");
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

  it.each([
    ["evening", "2026-12-27T17:00", "Tonight, Sunday 27 December"],
    ["morning", "2026-12-28T06:00", "Today and tonight, Monday 28 December"],
    [
      "midday",
      "2026-12-28T12:00",
      "This afternoon and tonight, Monday 28 December",
    ],
  ] as const)(
    "names the day of issue in the heading of the %s forecast",
    (kind, issuedAt, heading) => {
      render(
        <ForecastReading
          kind={kind}
          values={{ issuedAt, advisories: NOTHING_IN_FORCE, summary: "Fair." }}
        />
      );
      expect(screen.getByRole("heading")).toHaveTextContent(heading);
    }
  );

  it("shows the reading at noon and leaves the maximum to the top of the report", () => {
    const { container } = render(
      <ForecastReading
        kind="midday"
        values={{ maxTemperature: "31", observedTemperature: "29.4" }}
      />
    );
    expect(texts(container, "dl dt, dl dd")).toEqual([
      "Midday temperature at MBIA",
      "29.4\u00a0°C",
    ]);
  });

  it("leads to the warnings also when nothing was in force", () => {
    render(
      <ForecastReading
        kind="evening"
        values={{ advisories: NOTHING_IN_FORCE, summary: "Fair." }}
      />
    );
    expect(screen.queryByText("What to watch when this was issued")).toBeNull();
    expect(
      screen.getByRole("link", { name: "Alerts and warnings in effect now" })
    ).toHaveAttribute("href", "/alerts");
  });

  it("shows the sun times of a new morning issue under their own names", () => {
    const { container } = render(
      <ForecastReading
        kind="morning"
        values={{ sunsetToday: "17:52", sunriseTomorrow: "06:27" }}
      />
    );
    expect(texts(container, "dl dt, dl dd")).toEqual([
      "Sunset today",
      "5:52 p.m.",
      "Sunrise tomorrow",
      "6:27 a.m.",
    ]);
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

  it.each([
    undefined,
    " ",
    "not JSON",
    '{"items":"?"}',
    '{"complete":true,"items":[{"colour":"red"}]}',
  ])("says that the alerts are not known for the snapshot %j", (advisories) => {
    render(
      <ForecastReading
        kind="evening"
        values={advisories === undefined ? {} : { advisories }}
      />
    );
    expect(screen.getByText(UNCONFIRMED)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Alerts and warnings in effect now" })
    ).toHaveAttribute("href", "/alerts");
  });

  it("shows the typed words of an issue from before the snapshot", () => {
    render(
      <ForecastReading
        kind="morning"
        values={{ marineAlert: "Small craft: stay near the shore." }}
      />
    );
    expect(screen.getByText("Small craft: stay near the shore.")).toBeVisible();
    expect(screen.queryByText(UNCONFIRMED)).toBeNull();
  });

  it("tells a red warning from a green alert in words", () => {
    const advisories = JSON.stringify({
      complete: true,
      items: [
        { colour: "red", impacts: "Leave low ground.", title: "Flood" },
        { colour: "green", title: "Small craft" },
        { colour: "", title: "Tropical outlook" },
      ],
    });
    const { container } = render(
      <ForecastReading kind="evening" values={{ advisories }} />
    );
    expect(texts(container, "li")).toEqual([
      "Flood (red level): Leave low ground.",
      "Small craft (green level)",
      "Tropical outlook",
    ]);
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
      screen.getByRole("link", { name: "Alerts and warnings in effect now" })
    ).toHaveAttribute("href", "/alerts");
  });
});
