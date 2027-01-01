import { describe, expect, it, vi } from "vitest";
import { lastDay, nextDay } from "./days";
import { applySchema, codeOf, levelSchema } from "./inputs";
import { passFormPage } from "./pages";
import { checkWords, foundWords } from "./words";

describe("days, as FastAPI counts them", () => {
  it.each([
    ["2026-12-24", 24, "2028-12-24"],
    ["2026-12-31", 2, "2027-02-28"],
    ["2027-12-31", 2, "2028-02-29"],
    ["2026-08-31", 1, "2026-09-30"],
  ])("%s and %i months is %s", (day, months, last) => {
    expect(lastDay(day, months)).toBe(last);
  });

  it("goes over the end of a year", () => {
    expect(nextDay("2026-12-31")).toBe("2027-01-01");
  });
});

describe("the application", () => {
  const form = {
    action: "new",
    agreed: "on",
    applicant_name: " Ada Example ",
    company: "Example",
    conditions_version: "2",
    level_code: "landside",
    note: "",
    phone: "4735550100",
    previous_id: "",
    request: "b7b53a89-bacd-4028-bdcc-6e4968862c29",
  };

  it("sends what FastAPI takes", () => {
    expect(applySchema.parse(form)).toEqual({
      ...form,
      agreed: true,
      applicant_name: "Ada Example",
      note: null,
      previous_id: null,
    });
  });

  it("needs the tick, and a note for something else", () => {
    const { agreed: _, ...unticked } = form;
    expect(applySchema.safeParse(unticked).success).toBe(false);
    expect(applySchema.safeParse({ ...form, action: "other" }).success).toBe(
      false
    );
  });
});

it("makes the code of a new level from its name", () => {
  expect(codeOf("2nd Ramp & Apron!")).toBe("level-2nd-ramp-apron");
  expect(codeOf("&!")).toBe("");
  expect(
    levelSchema.parse({ code: "ramp", label: "Ramp", max_months: "12" })
  ).toMatchObject({
    code: "ramp",
    enabled: false,
    label: "Ramp",
    max_months: 12,
  });
});

it("answers a check with one sentence, and never as valid without a yes", () => {
  const none = { valid: false };
  const dates = { valid_from: "2027-01-02", valid_to: "2027-02-02" };
  expect(checkWords(none, "P1")).toContain("There is no pass");
  expect(checkWords({ ...none, ...dates }, "P1")).toContain("not valid yet");
  expect(checkWords({ ...none, ...dates, reason: "left" }, "P1")).toContain(
    "not valid: the holder is no longer"
  );
  expect(
    checkWords({ ...dates, level: "Landside", valid: true }, "P1")
  ).toContain("P1 is valid until Tuesday, 2 February 2027");
});

it("knows the page of each form", () => {
  expect(passFormPage("gaa", "passes")).toBe("/gaa/passes/apply");
  expect(passFormPage("gaa", "passes/p-1/correct")).toBe(
    "/gaa/passes/p-1/correct"
  );
  expect(passFormPage("gaa", "passes/p-1/return-card")).toBe("/gaa/passes/p-1");
  expect(passFormPage("gaa", "passes/visitors/v-1")).toBe(
    "/gaa/passes/visitors"
  );
  expect(passFormPage("gaa", "passes/p-1/delete")).toBeNull();
  expect(passFormPage("gaa", "constructor")).toBeNull();
});

it("says of a found pass whether it is still valid", () => {
  const pass = {
    applicant_name: "Ada Example",
    company: "Example",
    left: false,
    number: "P1",
    status: "issued",
    valid_to: "2027-01-01",
  } as const;
  vi.useFakeTimers({ toFake: ["Date"] });
  try {
    vi.setSystemTime("2027-01-02T03:59:59Z");
    expect(foundWords(pass)).toBe("Ada Example, Example: P1, Issued");
    expect(foundWords({ ...pass, left: true })).toBe(
      "Ada Example, Example: P1, Not valid, the holder is no longer in this organisation"
    );
    vi.setSystemTime("2027-01-02T04:00:00Z");
    expect(foundWords(pass)).toBe("Ada Example, Example: P1, Ended");
  } finally {
    vi.useRealTimers();
  }
});
