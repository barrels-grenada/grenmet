import { describe, expect, it } from "vitest";
import type {
  IssuedBulletin,
  ProductKind,
  ProductValues,
  PublishedProduct,
} from "./products";
import {
  emptyProduct,
  FORECAST_ISSUE_TIMES,
  followingDate,
  forecastSchedule,
  grenadaDate,
  ISSUE_TIMES,
  isCurrentProduct,
  LAND_FORECAST_KINDS,
  localDateTime,
  MARINE_FORECAST_AREA,
  MARINE_FORECAST_VALIDITY,
  nextClimateIssue,
  PRODUCT_KINDS,
  previousMonth,
  productFields,
  proposeBulletinNumber,
  withForecastSchedule,
} from "./products";

// Grenada is UTC-4 all year. Every expected value below is worked out by hand
// and written as plain text; nothing is computed with the code under test.
// No test reads the real clock: every call gets a fixed instant or date.

const KINDS = Object.keys(PRODUCT_KINDS) as ProductKind[];
const CLOCK_TIME = /^([01]\d|2[0-3]):[0-5]\d$/u;
const LAND_AREA = "Grenada, Carriacou and Petite Martinique";

describe("grenadaDate", () => {
  it.each([
    // Midnight in Grenada is 04:00 UTC.
    ["2028-03-10T03:59:00Z", "2028-03-09"],
    ["2028-03-10T04:00:00Z", "2028-03-10"],
    // Month end: 1 December 00:00 in Grenada is 04:00 UTC.
    ["2026-12-01T03:59:00Z", "2026-11-30"],
    ["2026-12-01T04:00:00Z", "2026-12-01"],
    ["2026-12-31T23:59:00Z", "2026-12-31"],
    // Year end.
    ["2027-01-01T03:59:00Z", "2026-12-31"],
    ["2027-01-01T04:00:00Z", "2027-01-01"],
    // Leap day.
    ["2028-03-01T03:59:00Z", "2028-02-29"],
    ["2028-03-01T04:00:00Z", "2028-03-01"],
    // Noon in Grenada is 16:00 UTC; there is no summer shift.
    ["2026-07-15T16:00:00Z", "2026-07-15"],
    ["2026-01-15T16:00:00Z", "2026-01-15"],
  ])("%s UTC is %s in Grenada", (instant, expected) => {
    expect(grenadaDate(Date.parse(instant))).toBe(expected);
  });
});

describe("followingDate", () => {
  it.each([
    ["2026-12-22", 1, "2026-12-23"],
    ["2026-04-30", 1, "2026-05-01"],
    ["2026-12-31", 1, "2027-01-01"],
    ["2028-02-28", 1, "2028-02-29"],
    ["2028-02-29", 1, "2028-03-01"],
    ["2027-02-28", 1, "2027-03-01"],
    ["2026-12-22", 0, "2026-12-22"],
    // 31 January plus 30 days: February 2026 has 28 days, so 2 March.
    ["2026-01-31", 30, "2026-03-02"],
    // Negative numbers count back (no caller does this today).
    ["2026-03-01", -1, "2026-02-28"],
    ["2028-03-01", -1, "2028-02-29"],
    ["2027-01-01", -1, "2026-12-31"],
    ["2026-12-22", -22, "2026-11-30"],
  ])("%s plus %i days is %s", (date, days, expected) => {
    expect(followingDate(date, days)).toBe(expected);
  });
});

describe("localDateTime", () => {
  it("reads a good value as Grenada time", () => {
    // 10:30 in Grenada on 22 December 2026 is 14:30 UTC.
    expect(localDateTime("2026-12-22T10:30")).toBe(1_797_949_800_000);
    // The start of 1970 in Grenada is 04:00 UTC: 4 hours in milliseconds.
    expect(localDateTime("1970-01-01T00:00")).toBe(14_400_000);
    // 23:59 on 31 December is 03:59 UTC on 1 January 2027.
    expect(localDateTime("2026-12-31T23:59")).toBe(1_798_775_940_000);
  });

  it("accepts 29 February in a leap year", () => {
    expect(localDateTime("2028-02-29T10:00")).toBe(
      Date.parse("2028-02-29T14:00:00Z")
    );
  });

  it.each([
    ["31 April", "2026-04-31T10:00"],
    ["29 February 2027", "2027-02-29T10:00"],
    ["month 13", "2026-13-01T10:00"],
    ["day 00", "2026-12-00T10:00"],
    ["hour 24", "2026-12-22T24:00"],
    ["minute 60", "2026-12-22T10:60"],
    ["missing leading zero on the hour", "2026-12-22T9:00"],
    ["missing leading zero on the month", "2026-1-22T10:30"],
    ["seconds at the end", "2026-12-22T10:30:00"],
    ["a zone letter at the end", "2026-12-22T10:30Z"],
    ["a zone offset at the end", "2026-12-22T10:30-04:00"],
    ["a space instead of T", "2026-12-22 10:30"],
    ["a date only", "2026-12-22"],
    ["an empty text", ""],
    ["words", "tomorrow morning"],
  ])("gives NaN for %s", (_name, value) => {
    expect(localDateTime(value)).toBeNaN();
  });
});

describe("forecastSchedule", () => {
  it("gives the morning forecast 07:00 to 07:00 the next day", () => {
    expect(forecastSchedule("morning", "2026-12-22")).toEqual({
      issuedAt: "2026-12-22T07:00",
      validFrom: "2026-12-22T07:00",
      validTo: "2026-12-23T07:00",
      periods: [
        {
          date: "2026-12-22",
          prefix: "",
          label: "Morning Forecast",
          validFrom: "2026-12-22T07:00",
          validTo: "2026-12-23T07:00",
        },
      ],
    });
  });

  it("gives the midday forecast 12:00 to 07:00 the next day", () => {
    expect(forecastSchedule("midday", "2026-12-22")).toEqual({
      issuedAt: "2026-12-22T12:00",
      validFrom: "2026-12-22T12:00",
      validTo: "2026-12-23T07:00",
      periods: [
        {
          date: "2026-12-22",
          prefix: "",
          label: "Midday Forecast",
          validFrom: "2026-12-22T12:00",
          validTo: "2026-12-23T07:00",
        },
      ],
    });
  });

  it("gives the Marine Forecast 05:00 to 05:00 the next day", () => {
    expect(forecastSchedule("marine-forecast", "2026-12-22")).toEqual({
      issuedAt: "2026-12-22T05:00",
      validFrom: "2026-12-22T05:00",
      validTo: "2026-12-23T05:00",
      periods: [
        {
          date: "2026-12-22",
          prefix: "",
          label: "Marine Forecast",
          validFrom: "2026-12-22T05:00",
          validTo: "2026-12-23T05:00",
        },
      ],
    });
  });

  it("gives the evening forecast tonight and four days, over a month end", () => {
    expect(forecastSchedule("evening", "2026-11-30")).toEqual({
      issuedAt: "2026-11-30T18:00",
      validFrom: "2026-11-30T18:00",
      validTo: "2026-12-05T07:00",
      periods: [
        {
          date: "2026-11-30",
          prefix: "",
          label: "Tonight",
          validFrom: "2026-11-30T18:00",
          validTo: "2026-12-01T07:00",
        },
        {
          date: "2026-12-01",
          prefix: "day1",
          label: "Day 1",
          validFrom: "2026-12-01T07:00",
          validTo: "2026-12-02T07:00",
        },
        {
          date: "2026-12-02",
          prefix: "day2",
          label: "Day 2",
          validFrom: "2026-12-02T07:00",
          validTo: "2026-12-03T07:00",
        },
        {
          date: "2026-12-03",
          prefix: "day3",
          label: "Day 3",
          validFrom: "2026-12-03T07:00",
          validTo: "2026-12-04T07:00",
        },
        {
          date: "2026-12-04",
          prefix: "day4",
          label: "Day 4",
          validFrom: "2026-12-04T07:00",
          validTo: "2026-12-05T07:00",
        },
      ],
    });
  });

  it("runs the evening forecast over a leap day and a year end", () => {
    const leap = forecastSchedule("evening", "2028-02-27");
    expect(leap?.periods.map((p) => p.date)).toEqual([
      "2028-02-27",
      "2028-02-28",
      "2028-02-29",
      "2028-03-01",
      "2028-03-02",
    ]);
    expect(leap?.validTo).toBe("2028-03-03T07:00");
    const year = forecastSchedule("evening", "2026-12-30");
    expect(year?.periods.map((p) => p.date)).toEqual([
      "2026-12-30",
      "2026-12-31",
      "2027-01-01",
      "2027-01-02",
      "2027-01-03",
    ]);
    expect(year?.validTo).toBe("2027-01-04T07:00");
  });

  it.each([
    "outlook",
    "marine",
    "climate-bulletin",
    "cyclone",
    "tsunami",
  ] as const)("gives nothing for %s, which is not a forecast", (kind) => {
    expect(forecastSchedule(kind, "2026-12-22")).toBeNull();
  });

  it.each([
    "",
    "tomorrow",
    "2026-02-30",
    "2027-02-29",
    "2026-13-01",
    "22-12-2026",
  ])("gives nothing for the unreadable date %j", (date) => {
    for (const kind of [
      "morning",
      "midday",
      "evening",
      "marine-forecast",
    ] as const) {
      expect(forecastSchedule(kind, date)).toBeNull();
    }
  });
});

describe("withForecastSchedule", () => {
  const stored: ProductValues = {
    issuedAt: "2026-12-22T09:15",
    validFrom: "2026-12-22T09:15",
    validTo: "2026-12-22T21:00",
    validity: "old text",
    forecaster: "A. Forecaster",
    summary: "Showers.",
    day1Weather: "Sunny",
  };

  it.each([
    [
      "morning",
      "2026-12-22T07:00",
      "2026-12-23T07:00",
      "Today and tonight (07:00–07:00)",
    ],
    [
      "midday",
      "2026-12-22T12:00",
      "2026-12-23T07:00",
      "This afternoon and tonight (12:00–07:00)",
    ],
    [
      "marine-forecast",
      "2026-12-22T05:00",
      "2026-12-23T05:00",
      MARINE_FORECAST_VALIDITY,
    ],
  ] as const)(
    "replaces the times of the %s forecast",
    (kind, from, to, validity) => {
      const result = withForecastSchedule(kind, stored);
      expect(result.issuedAt).toBe(from);
      expect(result.validFrom).toBe(from);
      expect(result.validTo).toBe(to);
      expect(result.validity).toBe(validity);
    }
  );

  it("sets the evening forecast's day dates and the long validity", () => {
    const result = withForecastSchedule("evening", {
      ...stored,
      issuedAt: "2026-11-30T16:00",
    });
    expect(result.issuedAt).toBe("2026-11-30T18:00");
    expect(result.validTo).toBe("2026-12-05T07:00");
    expect(result.validity).toBe(
      "Tonight (18:00–07:00) and four following days (07:00–07:00)"
    );
    expect(result.day1Date).toBe("2026-12-01");
    expect(result.day2Date).toBe("2026-12-02");
    expect(result.day3Date).toBe("2026-12-03");
    expect(result.day4Date).toBe("2026-12-04");
  });

  it("keeps every other value and changes only the schedule fields", () => {
    const result = withForecastSchedule("morning", stored);
    expect(result).toEqual({
      ...stored,
      issuedAt: "2026-12-22T07:00",
      validFrom: "2026-12-22T07:00",
      validTo: "2026-12-23T07:00",
      validity: "Today and tonight (07:00–07:00)",
    });
    const evening = withForecastSchedule("evening", stored);
    expect(evening.forecaster).toBe("A. Forecaster");
    expect(evening.summary).toBe("Showers.");
    expect(evening.day1Weather).toBe("Sunny");
  });

  it("does not change the values it was given", () => {
    const input = { ...stored };
    withForecastSchedule("evening", input);
    expect(input).toEqual(stored);
  });

  it("uses only the date of the stored issue time", () => {
    const result = withForecastSchedule("morning", {
      issuedAt: "2026-12-22T23:59:59",
    });
    expect(result.issuedAt).toBe("2026-12-22T07:00");
  });

  it("returns the values untouched for a kind that is no forecast", () => {
    const values = { issuedAt: "2026-12-22T09:15", validTo: "x" };
    expect(withForecastSchedule("outlook", values)).toBe(values);
    expect(withForecastSchedule("cyclone", values)).toBe(values);
  });

  it.each([
    ["no issue time", {}],
    ["an empty issue time", { issuedAt: "" }],
    ["an unreadable issue time", { issuedAt: "soon" }],
    ["an impossible date", { issuedAt: "2027-02-29T07:00" }],
  ])("returns the values untouched for %s", (_name, values) => {
    expect(withForecastSchedule("morning", values)).toBe(values);
  });
});

describe("isCurrentProduct", () => {
  const product = (
    kind: ProductKind,
    values: ProductValues,
    publishedAt = "2026-12-21T00:00:00Z"
  ): PublishedProduct => ({
    id: "p1",
    kind,
    publishedAt,
    revision: 1,
    values,
  });
  // The morning forecast of 22 December: 07:00 Grenada is 11:00 UTC.
  const morning = product("morning", { issuedAt: "2026-12-22T07:00" });

  it("is current exactly at its start", () => {
    expect(isCurrentProduct(morning, Date.parse("2026-12-22T11:00:00Z"))).toBe(
      true
    );
  });

  it("is not current one minute before its start", () => {
    expect(isCurrentProduct(morning, Date.parse("2026-12-22T10:59:00Z"))).toBe(
      false
    );
  });

  it("is current one minute before its end", () => {
    expect(isCurrentProduct(morning, Date.parse("2026-12-23T10:59:00Z"))).toBe(
      true
    );
  });

  it("is over exactly at its end", () => {
    expect(isCurrentProduct(morning, Date.parse("2026-12-23T11:00:00Z"))).toBe(
      false
    );
  });

  it("is over one minute after its end", () => {
    expect(isCurrentProduct(morning, Date.parse("2026-12-23T11:01:00Z"))).toBe(
      false
    );
  });

  it("uses the schedule of a forecast, not the times stored with it", () => {
    const odd = product("morning", {
      issuedAt: "2026-12-22T07:00",
      validFrom: "2026-12-22T07:00",
      validTo: "2026-12-22T08:00",
    });
    expect(isCurrentProduct(odd, Date.parse("2026-12-22T15:00:00Z"))).toBe(
      true
    );
  });

  it("covers the evening forecast for five days", () => {
    const evening = product("evening", { issuedAt: "2026-12-22T18:00" });
    // 18:00 Grenada is 22:00 UTC; the end is 27 December 07:00, 11:00 UTC.
    expect(isCurrentProduct(evening, Date.parse("2026-12-22T21:59:00Z"))).toBe(
      false
    );
    expect(isCurrentProduct(evening, Date.parse("2026-12-22T22:00:00Z"))).toBe(
      true
    );
    expect(isCurrentProduct(evening, Date.parse("2026-12-27T10:59:00Z"))).toBe(
      true
    );
    expect(isCurrentProduct(evening, Date.parse("2026-12-27T11:00:00Z"))).toBe(
      false
    );
  });

  it("covers the Marine Forecast from 05:00 to 05:00", () => {
    const marine = product("marine-forecast", { issuedAt: "2026-12-22T05:00" });
    // 05:00 Grenada is 09:00 UTC.
    expect(isCurrentProduct(marine, Date.parse("2026-12-22T08:59:00Z"))).toBe(
      false
    );
    expect(isCurrentProduct(marine, Date.parse("2026-12-22T09:00:00Z"))).toBe(
      true
    );
    expect(isCurrentProduct(marine, Date.parse("2026-12-23T08:59:00Z"))).toBe(
      true
    );
    expect(isCurrentProduct(marine, Date.parse("2026-12-23T09:00:00Z"))).toBe(
      false
    );
  });

  it("is not current before it was published", () => {
    const late = product(
      "morning",
      { issuedAt: "2026-12-22T07:00" },
      "2026-12-22T13:00:00Z"
    );
    expect(isCurrentProduct(late, Date.parse("2026-12-22T12:59:00Z"))).toBe(
      false
    );
    expect(isCurrentProduct(late, Date.parse("2026-12-22T13:00:00Z"))).toBe(
      true
    );
  });

  it("is not current when the publication time is unreadable", () => {
    const bad = product("morning", { issuedAt: "2026-12-22T07:00" }, "later");
    expect(isCurrentProduct(bad, Date.parse("2026-12-22T15:00:00Z"))).toBe(
      false
    );
  });

  it("is not current when a forecast has no readable issue time", () => {
    const now = Date.parse("2026-12-22T15:00:00Z");
    expect(isCurrentProduct(product("morning", {}), now)).toBe(false);
    expect(
      isCurrentProduct(
        product("morning", { issuedAt: "2027-02-29T07:00" }),
        now
      )
    ).toBe(false);
  });

  describe("a bulletin, which keeps the times it was given", () => {
    const cyclone = product("cyclone", {
      issuedAt: "2026-12-22T10:00",
      validFrom: "2026-12-22T10:00",
      validTo: "2026-12-23T10:00",
    });

    it("starts and ends exactly on its stored times", () => {
      // 10:00 Grenada is 14:00 UTC.
      expect(
        isCurrentProduct(cyclone, Date.parse("2026-12-22T13:59:00Z"))
      ).toBe(false);
      expect(
        isCurrentProduct(cyclone, Date.parse("2026-12-22T14:00:00Z"))
      ).toBe(true);
      expect(
        isCurrentProduct(cyclone, Date.parse("2026-12-23T13:59:00Z"))
      ).toBe(true);
      expect(
        isCurrentProduct(cyclone, Date.parse("2026-12-23T14:00:00Z"))
      ).toBe(false);
    });

    it.each(["issuedAt", "validFrom", "validTo"] as const)(
      "is not current when %s is unreadable",
      (key) => {
        const bad = product("cyclone", { ...cyclone.values, [key]: "soon" });
        expect(isCurrentProduct(bad, Date.parse("2026-12-22T20:00:00Z"))).toBe(
          false
        );
      }
    );

    it("is not current when the end is missing", () => {
      const open = product("cyclone", {
        issuedAt: "2026-12-22T10:00",
        validFrom: "2026-12-22T10:00",
      });
      expect(isCurrentProduct(open, Date.parse("2026-12-22T20:00:00Z"))).toBe(
        false
      );
    });
  });
});

describe("emptyProduct", () => {
  it.each(KINDS)("%s has every field of its kind and the area set", (kind) => {
    const values = emptyProduct(kind, "2026-12-22");
    for (const { key } of productFields(kind))
      expect(values).toHaveProperty(key);
    expect(values.area).not.toBe("");
  });

  it("fills the morning forecast", () => {
    const values = emptyProduct("morning", "2026-12-22");
    expect(values.area).toBe(LAND_AREA);
    expect(values.issuedAt).toBe("2026-12-22T07:00");
    expect(values.validFrom).toBe("2026-12-22T07:00");
    expect(values.validTo).toBe("2026-12-23T07:00");
    expect(values.validity).toBe("Today and tonight (07:00–07:00)");
    expect(values.summary).toBe("");
  });

  it("uses an issue time that is passed in, then the schedule fixes it", () => {
    const values = emptyProduct("midday", "2026-12-22", "13:45");
    expect(values.issuedAt).toBe("2026-12-22T12:00");
    expect(values.validFrom).toBe("2026-12-22T12:00");
    expect(values.validTo).toBe("2026-12-23T07:00");
  });

  it("fills the midday forecast", () => {
    const values = emptyProduct("midday", "2026-12-22");
    expect(values.issuedAt).toBe("2026-12-22T12:00");
    expect(values.validity).toBe("This afternoon and tonight (12:00–07:00)");
  });

  it("fills the Marine Forecast", () => {
    const values = emptyProduct("marine-forecast", "2026-12-22");
    expect(values.area).toBe(MARINE_FORECAST_AREA);
    expect(values.issuedAt).toBe("2026-12-22T05:00");
    expect(values.validTo).toBe("2026-12-23T05:00");
    expect(values.validity).toBe("05:00 today to 05:00 tomorrow");
  });

  describe("the evening forecast", () => {
    it("fills the day dates over a month end", () => {
      const values = emptyProduct("evening", "2026-11-30");
      expect(values.issuedAt).toBe("2026-11-30T18:00");
      expect(values.validTo).toBe("2026-12-05T07:00");
      expect(values.day1Date).toBe("2026-12-01");
      expect(values.day2Date).toBe("2026-12-02");
      expect(values.day3Date).toBe("2026-12-03");
      expect(values.day4Date).toBe("2026-12-04");
    });

    it("fills the day dates over a year end and a leap day", () => {
      const year = emptyProduct("evening", "2026-12-29");
      expect([
        year.day1Date,
        year.day2Date,
        year.day3Date,
        year.day4Date,
      ]).toEqual(["2026-12-30", "2026-12-31", "2027-01-01", "2027-01-02"]);
      const leap = emptyProduct("evening", "2028-02-27");
      expect([
        leap.day1Date,
        leap.day2Date,
        leap.day3Date,
        leap.day4Date,
      ]).toEqual(["2028-02-28", "2028-02-29", "2028-03-01", "2028-03-02"]);
    });

    it("ends with the schedule's validity text", () => {
      expect(emptyProduct("evening", "2026-12-22").validity).toBe(
        "Tonight (18:00–07:00) and four following days (07:00–07:00)"
      );
    });
  });

  describe("the tropical weather outlook", () => {
    it("fills the source, area and area of special interest", () => {
      const values = emptyProduct("outlook", "2026-12-22");
      expect(values.source).toBe("National Hurricane Center (NHC)");
      expect(values.area).toBe(
        "Tropical North Atlantic Ocean, Caribbean Sea and Gulf of Mexico"
      );
      expect(values.specialInterest).toBe("10–20°N and 40–65°W");
      expect(values.validTo).toBe("");
    });

    it.each([
      ["02:00", "2026-12-22T08:00"],
      ["08:00", "2026-12-22T14:00"],
      ["14:00", "2026-12-22T20:00"],
      // After 20:00 the next update is after midnight.
      ["20:00", "2026-12-23T02:00"],
    ])("issued at %s, the next update is %s", (time, next) => {
      const values = emptyProduct("outlook", "2026-12-22", time);
      expect(values.issuedAt).toBe(`2026-12-22T${time}`);
      expect(values.validFrom).toBe(`2026-12-22T${time}`);
      expect(values.nextUpdate).toBe(next);
    });

    it("runs the 20:00 update over a month end, a year end and a leap day", () => {
      expect(emptyProduct("outlook", "2026-11-30", "20:00").nextUpdate).toBe(
        "2026-12-01T02:00"
      );
      expect(emptyProduct("outlook", "2026-12-31", "20:00").nextUpdate).toBe(
        "2027-01-01T02:00"
      );
      expect(emptyProduct("outlook", "2028-02-28", "20:00").nextUpdate).toBe(
        "2028-02-29T02:00"
      );
    });

    it("starts at 02:00 when no time is passed", () => {
      const values = emptyProduct("outlook", "2026-12-22");
      expect(values.issuedAt).toBe("2026-12-22T02:00");
      expect(values.nextUpdate).toBe("2026-12-22T08:00");
    });

    it("leaves the next update empty when the issue time is empty", () => {
      const values = emptyProduct("outlook", "2026-12-22", "");
      expect(values.nextUpdate).toBe("");
      expect(values.issuedAt).toBe("");
    });
  });

  describe("a GMS alert", () => {
    it("is green and lasts 24 hours from the issue time", () => {
      const values = emptyProduct("flood", "2026-12-22", "09:30");
      expect(values.level).toBe("Green");
      expect(values.issuedAt).toBe("2026-12-22T09:30");
      expect(values.validFrom).toBe("2026-12-22T09:30");
      expect(values.validTo).toBe("2026-12-23T09:30");
    });

    it("lasts 24 hours over a month end, a year end and a leap day", () => {
      expect(emptyProduct("wind", "2026-11-30", "23:00").validTo).toBe(
        "2026-12-01T23:00"
      );
      expect(emptyProduct("heat", "2026-12-31", "00:00").validTo).toBe(
        "2027-01-01T00:00"
      );
      expect(emptyProduct("dust", "2028-02-28", "10:00").validTo).toBe(
        "2028-02-29T10:00"
      );
    });

    it("has no times when the issue time is empty", () => {
      const values = emptyProduct("cyclone", "2026-12-22", "");
      expect(values.level).toBe("Green");
      expect(values.issuedAt).toBe("");
      expect(values.validFrom).toBe("");
      expect(values.validTo).toBe("");
    });

    it("has no times when no issue time is passed, as no hour is fixed", () => {
      const values = emptyProduct("tsunami", "2026-12-22");
      expect(values.issuedAt).toBe("");
      expect(values.validTo).toBe("");
    });

    it("fills the marine area for the Small Craft bulletin", () => {
      const values = emptyProduct("marine", "2026-12-22", "05:00");
      expect(values.area).toBe(MARINE_FORECAST_AREA);
      expect(values.validTo).toBe("2026-12-23T05:00");
    });
  });

  describe("the climate bulletin", () => {
    it.each([
      // date, month reviewed, end of validity
      ["2026-12-14", "2026-11", "2027-01-15T23:59"],
      ["2026-12-15", "2026-11", "2027-01-15T23:59"],
      ["2026-12-16", "2026-11", "2027-01-15T23:59"],
      ["2026-12-31", "2026-11", "2027-01-15T23:59"],
      ["2027-01-14", "2026-12", "2027-02-15T23:59"],
      ["2027-01-15", "2026-12", "2027-02-15T23:59"],
      ["2027-01-16", "2026-12", "2027-02-15T23:59"],
      ["2026-12-13", "2026-11", "2026-12-15T23:59"],
      ["2027-01-01", "2026-12", "2027-01-15T23:59"],
    ])("issued on %s reviews %s and is valid to %s", (date, month, validTo) => {
      const values = emptyProduct("climate-bulletin", date);
      expect(values.month).toBe(month);
      expect(values.validTo).toBe(validTo);
    });

    it("is issued at 10:00 on the given date and says until when", () => {
      const values = emptyProduct("climate-bulletin", "2026-12-15");
      expect(values.issuedAt).toBe("2026-12-15T10:00");
      expect(values.validFrom).toBe("2026-12-15T10:00");
      expect(values.validity).toBe("Until the next monthly bulletin");
      expect(values.area).toBe(LAND_AREA);
    });

    it("keeps an issue time that is passed in", () => {
      const values = emptyProduct("climate-bulletin", "2026-12-15", "09:30");
      expect(values.issuedAt).toBe("2026-12-15T09:30");
      expect(values.validFrom).toBe("2026-12-15T09:30");
    });
  });
});

describe("previousMonth", () => {
  it.each([
    ["2026-12-15", "2026-11"],
    ["2026-01-15", "2025-12"],
    ["2026-01-01", "2025-12"],
    ["2026-03-31", "2026-02"],
    ["2028-03-01", "2028-02"],
    ["2026-02-28", "2026-01"],
    ["2026-07-04", "2026-06"],
  ])("the month before %s is %s", (date, expected) => {
    expect(previousMonth(date)).toBe(expected);
  });

  it.each(["", "soon", "2026", "abc-def-ghi", "2026-00-10", "0000-12-01"])(
    "gives an empty text for the unreadable %j",
    (date) => {
      expect(previousMonth(date)).toBe("");
    }
  );
});

describe("nextClimateIssue", () => {
  it.each([
    ["2026-01-01", "2026-01-15"],
    ["2026-01-14", "2026-01-15"],
    ["2026-01-15", "2026-02-15"],
    ["2026-01-16", "2026-02-15"],
    ["2026-11-14", "2026-11-15"],
    ["2026-12-14", "2026-12-15"],
    ["2026-12-15", "2027-01-15"],
    ["2026-12-16", "2027-01-15"],
    ["2026-12-31", "2027-01-15"],
    ["2026-01-31", "2026-02-15"],
  ])("the issue after %s is on %s", (date, expected) => {
    expect(nextClimateIssue(date)).toBe(expected);
  });

  it.each(["", "soon", "2026-12", "2026-12-00", "abc-def-ghi"])(
    "gives an empty text for the unreadable %j",
    (date) => {
      expect(nextClimateIssue(date)).toBe("");
    }
  );
});

describe("proposeBulletinNumber", () => {
  const issue = (
    id: string,
    over: {
      kind?: ProductKind;
      published?: number | null;
      issuedAt?: string;
      validTo?: string;
      number?: string;
      notice?: string;
    } = {}
  ): IssuedBulletin => ({
    id,
    kind: over.kind ?? "cyclone",
    publishedRevision: over.published === undefined ? 1 : over.published,
    values: {
      issuedAt: over.issuedAt ?? "2026-12-22T10:00",
      validTo: over.validTo ?? "2026-12-23T10:00",
      bulletinNumber: over.number ?? "2",
      ...(over.notice === undefined ? {} : { notice: over.notice }),
    },
  });
  const propose = (
    issuedAt: string,
    products: IssuedBulletin[],
    excludeId?: string
  ) => proposeBulletinNumber("cyclone", issuedAt, products, excludeId);

  it("starts at 1 when there is no earlier issue", () => {
    expect(propose("2026-12-22T16:00", [])).toBe("1");
  });

  it("continues the number of the earlier issue", () => {
    expect(propose("2026-12-22T16:00", [issue("a")])).toBe("3");
  });

  it("continues at the same minute as the earlier issue", () => {
    expect(propose("2026-12-22T10:00", [issue("a")])).toBe("3");
  });

  it("starts again at 1 when the new issue time is unreadable", () => {
    expect(propose("", [issue("a")])).toBe("1");
    expect(propose("soon", [issue("a")])).toBe("1");
    expect(propose("2027-02-29T10:00", [issue("a")])).toBe("1");
  });

  it("starts again after an All clear", () => {
    expect(
      propose("2026-12-22T16:00", [issue("a", { notice: "All clear" })])
    ).toBe("1");
    expect(
      propose("2026-12-22T16:00", [issue("a", { notice: "  All clear " })])
    ).toBe("1");
  });

  it("continues after another notice", () => {
    expect(
      propose("2026-12-22T16:00", [issue("a", { notice: "Update" })])
    ).toBe("3");
  });

  it("continues exactly at the expiry and starts again a minute later", () => {
    expect(propose("2026-12-23T10:00", [issue("a")])).toBe("3");
    expect(propose("2026-12-23T10:01", [issue("a")])).toBe("1");
  });

  it("ignores an issue of another kind", () => {
    expect(propose("2026-12-22T16:00", [issue("a", { kind: "flood" })])).toBe(
      "1"
    );
  });

  it("counts for its own kind when another kind is newer", () => {
    expect(
      propose("2026-12-22T16:00", [
        issue("a", { number: "4", issuedAt: "2026-12-22T08:00" }),
        issue("b", {
          kind: "flood",
          number: "9",
          issuedAt: "2026-12-22T12:00",
        }),
      ])
    ).toBe("5");
  });

  it("ignores an issue that is not published", () => {
    expect(propose("2026-12-22T16:00", [issue("a", { published: null })])).toBe(
      "1"
    );
    expect(propose("2026-12-22T16:00", [issue("a", { published: 0 })])).toBe(
      "1"
    );
  });

  it("ignores the issue being edited", () => {
    expect(propose("2026-12-22T16:00", [issue("a")], "a")).toBe("1");
    expect(
      propose(
        "2026-12-22T16:00",
        [
          issue("a", { number: "3", issuedAt: "2026-12-22T12:00" }),
          issue("b", { number: "1", issuedAt: "2026-12-22T09:00" }),
        ],
        "a"
      )
    ).toBe("2");
  });

  it("ignores an issue made after the new issue time", () => {
    expect(propose("2026-12-22T09:00", [issue("a")])).toBe("1");
  });

  it.each(["3A", "", "abc", "0", "-1", "2.5", "1e1x"])(
    "starts again at 1 when the earlier number is %j",
    (number) => {
      expect(propose("2026-12-22T16:00", [issue("a", { number })])).toBe("1");
    }
  );

  it("ignores an earlier issue whose issue time is unreadable", () => {
    expect(
      propose("2026-12-22T16:00", [issue("a", { issuedAt: "soon" })])
    ).toBe("1");
    expect(
      propose("2026-12-22T16:00", [
        issue("a", { number: "1", issuedAt: "2026-12-22T08:00" }),
        issue("b", { number: "7", issuedAt: "" }),
      ])
    ).toBe("2");
  });

  it("ignores an earlier issue whose expiry is unreadable", () => {
    expect(propose("2026-12-22T16:00", [issue("a", { validTo: "soon" })])).toBe(
      "1"
    );
    expect(
      propose("2026-12-22T16:00", [
        issue("a", { number: "1", issuedAt: "2026-12-22T08:00" }),
        issue("b", { number: "7", validTo: "" }),
      ])
    ).toBe("2");
  });

  it("follows the newest of two earlier issues, in any order", () => {
    const older = issue("a", { number: "1", issuedAt: "2026-12-22T08:00" });
    const newer = issue("b", { number: "2", issuedAt: "2026-12-22T14:00" });
    expect(propose("2026-12-22T18:00", [older, newer])).toBe("3");
    expect(propose("2026-12-22T18:00", [newer, older])).toBe("3");
  });

  it("lets the newest issue decide when it was an All clear", () => {
    const older = issue("a", { number: "1", issuedAt: "2026-12-22T08:00" });
    const clear = issue("b", {
      number: "2",
      issuedAt: "2026-12-22T14:00",
      notice: "All clear",
    });
    expect(propose("2026-12-22T18:00", [older, clear])).toBe("1");
    expect(propose("2026-12-22T18:00", [clear, older])).toBe("1");
  });

  it("lets the newest issue decide when the older one was an All clear", () => {
    const clear = issue("a", {
      number: "5",
      issuedAt: "2026-12-22T08:00",
      notice: "All clear",
    });
    const newer = issue("b", { number: "1", issuedAt: "2026-12-22T14:00" });
    expect(propose("2026-12-22T18:00", [clear, newer])).toBe("2");
    expect(propose("2026-12-22T18:00", [newer, clear])).toBe("2");
  });
});

describe("issue times", () => {
  it("lists the outlook's four times earliest first", () => {
    expect(ISSUE_TIMES.outlook).toEqual(["02:00", "08:00", "14:00", "20:00"]);
  });

  it("gives the forecasts one time each", () => {
    expect(ISSUE_TIMES.morning).toEqual(["07:00"]);
    expect(ISSUE_TIMES.midday).toEqual(["12:00"]);
    expect(ISSUE_TIMES.evening).toEqual(["18:00"]);
    expect(ISSUE_TIMES.marine).toEqual(["05:00"]);
    expect(ISSUE_TIMES["marine-forecast"]).toEqual(["05:00"]);
  });

  it("gives no fixed time to the climate bulletin and the GMS alerts", () => {
    expect(ISSUE_TIMES["climate-bulletin"]).toBeUndefined();
    expect(ISSUE_TIMES.cyclone).toBeUndefined();
  });

  it("writes every time as HH:MM, earliest first", () => {
    for (const times of Object.values(ISSUE_TIMES)) {
      for (const time of times ?? []) {
        expect(time).toMatch(CLOCK_TIME);
      }
      expect(times).toEqual([...(times ?? [])].sort());
    }
  });

  it("orders the land forecasts morning, midday, evening", () => {
    expect(LAND_FORECAST_KINDS).toEqual(["morning", "midday", "evening"]);
    expect(FORECAST_ISSUE_TIMES).toEqual(["07:00", "12:00", "18:00"]);
  });
});
