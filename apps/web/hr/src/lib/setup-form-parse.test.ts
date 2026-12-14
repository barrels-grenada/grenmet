import { describe, expect, it } from "vitest";
import {
  parseGradeForm,
  parseHolidayForm,
  parseShiftForm,
} from "@/lib/setup-form-parse";

function form(values: Record<string, string>): FormData {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

describe("parseGradeForm", () => {
  it("upper-cases the code and reads the retired box", () => {
    const parsed = parseGradeForm(
      form({ code: "ao1", label: " Officer ", rank: "3", inactive: "on" })
    );
    expect(parsed).toEqual({
      ok: true,
      value: {
        band: "",
        code: "AO1",
        isActive: false,
        label: "Officer",
        rank: 3,
      },
    });
  });
  it("refuses a bad code, rank or empty name", () => {
    expect(
      parseGradeForm(form({ code: "a b", label: "x", rank: "1" })).ok
    ).toBe(false);
    expect(parseGradeForm(form({ code: "A", label: "x", rank: "0" })).ok).toBe(
      false
    );
    expect(parseGradeForm(form({ code: "A", label: " ", rank: "1" })).ok).toBe(
      false
    );
  });
});

describe("parseHolidayForm", () => {
  it("accepts a real date and rejects an impossible one", () => {
    expect(
      parseHolidayForm(form({ name: "Carnival", date: "2027-08-09" })).ok
    ).toBe(true);
    expect(parseHolidayForm(form({ name: "X", date: "2027-02-30" })).ok).toBe(
      false
    );
    expect(parseHolidayForm(form({ name: "", date: "2027-02-01" })).ok).toBe(
      false
    );
  });
});

describe("parseShiftForm", () => {
  const work = {
    code: "d1",
    label: "Day",
    category: "WORK",
    start: "06:00",
    end: "14:00",
  };
  it("reads a work shift", () => {
    expect(parseShiftForm(form(work))).toMatchObject({
      ok: true,
      value: {
        code: "D1",
        startTime: "06:00",
        endTime: "14:00",
        breakMinutes: 0,
      },
    });
  });
  it("needs times for work, and valid times and break", () => {
    expect(parseShiftForm(form({ ...work, start: "" })).ok).toBe(false);
    expect(parseShiftForm(form({ ...work, end: "25:00" })).ok).toBe(false);
    expect(parseShiftForm(form({ ...work, break: "999" })).ok).toBe(false);
    expect(parseShiftForm(form({ ...work, category: "NOPE" })).ok).toBe(false);
    expect(
      parseShiftForm(form({ code: "off", label: "Off", category: "OFF" })).ok
    ).toBe(true);
  });
});

describe("edit-only hidden fields", () => {
  it("reads the holiday source and the previous shift category", () => {
    const holiday = parseHolidayForm(
      form({ name: "Carnival", date: "2027-08-09", source: "provisional" })
    );
    expect(holiday).toMatchObject({
      ok: true,
      value: { source: "provisional" },
    });
    const shift = parseShiftForm(
      form({
        code: "D1",
        label: "Day",
        category: "OFF",
        previous_category: "WORK",
      })
    );
    expect(shift).toMatchObject({
      ok: true,
      value: { previousCategory: "WORK" },
    });
  });
});
