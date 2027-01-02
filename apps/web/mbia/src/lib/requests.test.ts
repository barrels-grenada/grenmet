import { describe, expect, it } from "vitest";
import { REQUEST_FORMS, requestFormBySlug } from "./request-kinds";
import { formatDay, grenadaDay, parseRequest } from "./requests";

const NOW = new Date("2027-02-10T15:00:00Z");

const SENDER = { name: "Jane Reader", email: "jane@example.test" };

const ANSWERS: Record<string, Record<string, string | string[]>> = {
  "noise-complaint": {
    occurred_on: "2027-02-10",
    heard_at: "11:00",
    place: "Example Hill",
    sound: "A low rumble",
    frequency: "Twice",
  },
  "camera-footage": {
    occurred_on: "2027-02-10",
    from_time: "09:45",
    to_time: "10:45",
    place: "Example Square",
    reason: "Find a missing case",
    in_footage: "no",
  },
  "lost-property": {
    category: "bag",
    description: "Blue backpack",
    lost_on: "2027-02-09",
    lost_where: "Check-in hall",
  },
  "passenger-assistance": {
    needs: ["wheelchair", "guiding"],
    direction: "arriving",
    travel_date: "2027-03-01",
    flight_number: "XX 123",
  },
  feedback: { type: "compliment", message: "The staff were very kind." },
  "filming-photography": {
    project: "A short travel film",
    places: "Terminal front",
    start_date: "2027-03-01",
    end_date: "2027-03-02",
    people: "4",
  },
  "late-opening": {
    airline: "Example Air",
    flight_number: "XX9",
    direction: "arriving",
    flight_date: "2027-03-01",
    expected_time: "23:40",
    reason: "Late inbound aircraft",
  },
  "cold-storage": {
    company: "Example Foods",
    goods: "Chilled fish",
    pieces: "10",
    weight_kg: "400",
    min_temperature_c: "0",
    max_temperature_c: "4",
    start_date: "2027-03-01",
    end_date: "2027-03-02",
  },
};

function parse(
  slug: string,
  change: Record<string, string | string[]> = {},
  airports: string[] = [],
  now: Date | null = NOW
) {
  const form = requestFormBySlug(slug);
  if (!form) {
    throw new Error(`no form ${slug}`);
  }
  const data = new FormData();
  for (const [key, value] of Object.entries({
    ...SENDER,
    ...ANSWERS[slug],
    ...change,
  })) {
    for (const item of [value].flat()) {
      data.append(key, item);
    }
  }
  return parseRequest(form, airports, data, now);
}

function problems(...args: Parameters<typeof parse>) {
  const parsed = parse(...args);
  return parsed.ok ? [] : Object.keys(parsed.problems);
}

describe("parseRequest", () => {
  it.each(REQUEST_FORMS.map((form) => [form.slug, form.kind]))(
    "accepts a complete %s form",
    (slug, kind) => {
      const parsed = parse(slug);
      expect(parsed).toMatchObject({
        ok: true,
        body: { ...SENDER, details: { kind } },
      });
    }
  );

  it("requires a past time and a single short window in Grenada time", () => {
    expect(problems("noise-complaint", { heard_at: "11:01" })).toEqual([
      "heard_at",
    ]);
    for (const to_time of ["09:45", "09:40", "10:46", "11:01"]) {
      expect(problems("camera-footage", { to_time })).toEqual(["to_time"]);
    }
    expect(
      problems("camera-footage", { from_time: "10:45", to_time: "11:01" })
    ).toEqual(["to_time"]);
    expect(problems("camera-footage", { in_footage: "" })).toEqual([
      "in_footage",
    ]);
  });

  it("sends numbers as numbers and leaves empty answers out", () => {
    const parsed = parse("filming-photography", { equipment: "  " });
    expect(parsed).toMatchObject({ body: { details: { people: 4 } } });
    expect(JSON.stringify(parsed)).not.toContain("equipment");
  });

  it("names every wrong answer, in the order on the page", () => {
    expect(
      problems("lost-property", { category: "", description: "x", email: "no" })
    ).toEqual(["category", "description", "email"]);
    expect(problems("passenger-assistance", { needs: [] })).toEqual(["needs"]);
  });

  it("refuses days on the wrong side of today in Grenada", () => {
    expect(problems("lost-property", { lost_on: "2027-02-11" })).toEqual([
      "lost_on",
    ]);
    expect(problems("late-opening", { flight_date: "2027-02-09" })).toEqual([
      "flight_date",
    ]);
  });

  // The API has the same limit (apps/api/fastapi/src/requests/kinds.py).
  it("takes days up to 365 days away", () => {
    const away = (days: number) => grenadaDay(NOW, days);
    expect(parse("late-opening", { flight_date: away(365) }).ok).toBe(true);
    expect(problems("late-opening", { flight_date: away(366) })).toEqual([
      "flight_date",
    ]);
    expect(parse("lost-property", { lost_on: away(-365) }).ok).toBe(true);
    expect(problems("lost-property", { lost_on: away(-366) })).toEqual([
      "lost_on",
    ]);
  });

  it("holds no date against today for a second try", () => {
    const passed = { flight_date: "2027-02-09" };
    expect(parse("late-opening", passed, [], null).ok).toBe(true);
    expect(parse("late-opening", { ...passed, reason: "" }, [], null).ok).toBe(
      false
    );
  });

  it("refuses a last day before the first and a range upside down", () => {
    expect(problems("filming-photography", { end_date: "2027-02-20" })).toEqual(
      ["end_date"]
    );
    expect(problems("cold-storage", { max_temperature_c: "-5" })).toEqual([
      "max_temperature_c",
    ]);
  });

  it("names both limits of a number", () => {
    const parsed = parse("cold-storage", {
      pieces: "100001",
      weight_kg: "200001",
    });
    expect(parsed).toMatchObject({
      problems: {
        pieces: expect.stringContaining("100,000"),
        weight_kg: expect.stringContaining("200,000"),
      },
    });
  });

  it("asks for the airport only where there is a choice", () => {
    const airports = ["North", "South"];
    expect(problems("feedback", {}, airports)).toEqual(["airport"]);
    expect(parse("feedback", { airport: "North" }, airports)).toMatchObject({
      ok: true,
      body: { airport: "North" },
    });
  });
});

describe("days", () => {
  it("counts in Grenada time", () => {
    expect(grenadaDay(new Date("2027-01-01T02:00:00Z"))).toBe("2026-12-31");
    expect(formatDay("2027-01-01T02:00:00Z")).toBe("31 December 2026");
  });
});
