import { describe, expect, it } from "vitest";
import type { FormTexts } from "./form";
import { EMPTY_FORM, formFromRow, parseForm } from "./form";

const base: FormTexts = {
  ...EMPTY_FORM,
  element: "air_temperature",
  max_step: "3",
  range_max: "45",
  range_min: "-5",
  spike_sigma: "3",
  spike_window: "6",
  step_window_minutes: "15",
  stuck_count: "4",
};

describe("parseForm", () => {
  it("turns the texts into the request body, blank station meaning the default", () => {
    const result = parseForm(base);
    expect(result).toEqual({
      body: {
        max_step: 3,
        range_max: 45,
        range_min: -5,
        spike_sigma: 3,
        spike_window: 6,
        station_id: null,
        step_window_minutes: 15,
        stuck_count: 4,
      },
      element: "air_temperature",
      ok: true,
    });
  });

  it("keeps a station override and sends blanks as null (check off)", () => {
    const result = parseForm({
      ...EMPTY_FORM,
      element: "pressure",
      range_max: "1100",
      station_id: " 78958 ",
    });
    expect(result.ok && result.body.station_id).toBe("78958");
    expect(result.ok && result.body.max_step).toBeNull();
  });

  it.each([
    ["no element", { element: " " }],
    ["a bad element", { element: "air temp" }],
    ["not a number", { range_min: "abc" }],
    ["min above max", { range_min: "50" }],
    ["step without window", { step_window_minutes: "" }],
    ["window without step", { max_step: "" }],
    ["zero step", { max_step: "0" }],
    ["fractional window", { step_window_minutes: "1.5" }],
    ["window too long", { step_window_minutes: "5000" }],
    ["stuck of one", { stuck_count: "1" }],
    ["spike window without sigma", { spike_sigma: "" }],
    ["spike window of two", { spike_window: "2" }],
    ["zero sigma", { spike_sigma: "0" }],
    ["huge value", { range_max: "1e9" }],
  ])("refuses %s", (_name, patch) => {
    expect(parseForm({ ...base, ...patch }).ok).toBe(false);
  });
});

describe("formFromRow", () => {
  it("fills the texts and blanks for off checks", () => {
    expect(
      formFromRow({
        element: "wind_speed",
        max_step: null,
        range_max: 80,
        range_min: null,
        spike_sigma: null,
        spike_window: null,
        station_id: "78958",
        step_window_minutes: null,
        stuck_count: null,
        updated_at: "2026-12-16T10:00:00Z",
      })
    ).toEqual({
      ...EMPTY_FORM,
      element: "wind_speed",
      range_max: "80",
      station_id: "78958",
    });
  });
});
