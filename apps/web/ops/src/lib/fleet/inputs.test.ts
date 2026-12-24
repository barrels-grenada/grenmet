import { describe, expect, it } from "vitest";
import {
  changeSchema,
  checkSchema,
  faultSchema,
  newVehicleSchema,
} from "./inputs";

const REQUEST = "7f0a3f5e-0d64-4f6c-9a51-2f1f0b6a3c11";
const form = {
  "answer.brakes": "fault",
  "answer.tyres": "ok",
  list_version: "1",
  note: " ",
  odometer_km: "45210",
  release_id: "",
  "remark.brakes": " Grinding ",
  "remark.tyres": "typed, then all right",
  request: REQUEST,
  writer: "u-me",
};

describe("a check as it is sent", () => {
  it("keeps the answers, and a remark only beside what is not OK", () => {
    expect(checkSchema.parse(form)).toEqual({
      answers: [
        { answer: "fault", key: "brakes", remark: "Grinding" },
        { answer: "ok", key: "tyres" },
      ],
      list_version: 1,
      note: undefined,
      odometer_corrected: false,
      odometer_km: 45_210,
      release_id: null,
      request: REQUEST,
    });
  });

  it("never fills in an answer that nobody gave", () => {
    const { "answer.tyres": _, ...missing } = form;
    const named = { ...missing, "label.tyres": "Tyres and wheels" };
    const result = checkSchema.safeParse(named);
    expect(result.error?.issues[0]?.message).toBe(
      "Not answered yet: Tyres and wheels. Answer every point, then save the check."
    );
  });

  it("refuses an odometer that is not a whole number", () => {
    const result = checkSchema.safeParse({ ...form, odometer_km: "45.2" });
    expect(result.error?.issues[0]?.message).toContain("whole number");
  });
});

it("reads 'not safe to drive' as a safety fault, and assumes neither", () => {
  const fault = { note: "Brakes", request: REQUEST };
  expect(faultSchema.parse({ ...fault, safety: "no" }).safety).toBe(true);
  expect(faultSchema.parse({ ...fault, safety: "yes" }).safety).toBe(false);
  expect(faultSchema.safeParse(fault).success).toBe(false);
});

describe("the details of a vehicle", () => {
  const shown = {
    asset_code: "",
    home_place: "Depot",
    insurance_until: "",
    licence_until: "2027-03-01",
    name: "Crew truck",
    registration: "P 1",
    service_due_on: "",
  };
  const form = {
    ...shown,
    ...Object.fromEntries(
      Object.entries(shown).map(([field, value]) => [`shown.${field}`, value])
    ),
  };

  it("sends only what was changed, and null for what was emptied", () => {
    const changed = { ...form, name: " Crew ", registration: "" };
    expect(changeSchema.parse(changed)).toEqual({
      changes: { name: "Crew", registration: null },
      seen: { name: "Crew truck", registration: "P 1" },
    });
  });

  it("sends nothing when nothing was changed", () => {
    expect(changeSchema.safeParse(form).success).toBe(false);
  });

  it("asks for the kind", () => {
    const result = newVehicleSchema.safeParse({
      ...shown,
      kind: "",
      number: "Truck 2",
    });
    expect(result.error?.issues[0]?.message).toBe("Choose the kind of vehicle");
  });
});
