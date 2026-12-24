import { describe, expect, it } from "vitest";
import { checkSchema, faultSchema } from "./inputs";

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
    const result = checkSchema.safeParse(missing);
    expect(result.error?.issues[0]?.message).toBe(
      "Answer every point before you save the check."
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
