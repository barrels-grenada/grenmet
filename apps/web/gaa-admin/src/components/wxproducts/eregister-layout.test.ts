import { expect, it } from "vitest";
import type { FieldColumn } from "./eregister-layout";
import {
  cellUpdates,
  cellValue,
  entryEdit,
  FIELD_LABELS,
  REGISTER_FIELDS,
  REGISTER_KEYS,
  REGISTER_SECTIONS,
  signDigit,
  TIME_MARKS,
} from "./eregister-layout";

const find = (id: string): FieldColumn => {
  const column = REGISTER_FIELDS.find((candidate) => candidate.id === id);
  if (!column) throw new Error(`no column ${id}`);
  return column;
};

const stored = { air_temp: "0280", day: "30", time_utc: "12" };

it("shows Date-Time as one YYGG cell over day and hour", () => {
  const dateTime = find("date_time");
  expect(cellValue(dateTime, stored)).toBe("3012");
  expect(cellUpdates(dateTime, "0723", stored)).toEqual([
    ["day", "07"],
    ["time_utc", "23"],
  ]);
});

it("splits a temperature into the paper's 1Sn cell and the TTT cell", () => {
  const sign = find("air_temp:sign");
  const digits = find("air_temp:digits");
  expect(cellValue(sign, stored)).toBe("10");
  expect(cellValue(digits, stored)).toBe("280");
  expect(cellUpdates(sign, "11", stored)).toEqual([["air_temp", "1280"]]);
  expect(cellUpdates(digits, "345", stored)).toEqual([["air_temp", "0345"]]);
});

it("keeps a sign apart from its digits until they are complete", () => {
  const sign = find("air_temp:sign");
  const digits = find("air_temp:digits");
  let values: Record<string, string> = {};
  const key = (column: FieldColumn, text: string) => {
    values = {
      ...values,
      ...Object.fromEntries(cellUpdates(column, text, values)),
    };
    return values.air_temp;
  };
  // Sign 1 with "05" must never read as 105, which is plus 10.5 degrees.
  expect(key(sign, "1")).toBe("1 ");
  expect(key(digits, "0")).toBe("1 0");
  expect(key(digits, "05")).toBe("1 05");
  expect(signDigit(sign, values)).toBe("1");
  expect(cellValue(digits, values)).toBe("05");
  expect(key(digits, "050")).toBe("1050");
  // The same on the way back, and when the sign goes.
  expect(key(digits, "05")).toBe("1 05");
  expect(key(sign, "")).toBe("05");
  // Only the layout can make a sign gap. An entered space leaves the reading alone.
  expect(key(digits, "2 8")).toBe("05");
});

it("leaves the sign open until it is keyed, storing plain TTT", () => {
  const digits = find("air_temp:digits");
  expect(cellUpdates(digits, "280", {})).toEqual([["air_temp", "280"]]);
  expect(cellValue(find("air_temp:sign"), { air_temp: "280" })).toBe("");
});

it("repairs legacy blanks without splitting Past Weather at a new digit", () => {
  const past = find("past_wx_1");
  const values = { past_wx_1: "5", past_wx_2: "5  " };
  expect(cellUpdates(past, "5  ", values, entryEdit("55  ", "5  ", 0))).toEqual(
    [
      ["past_wx_1", ""],
      ["past_wx_2", "5  "],
    ]
  );
  expect(cellUpdates(past, " 55 ", values)).toEqual([]);
});

it("stores only real fields and names issues by paper column", () => {
  expect(REGISTER_KEYS).toContain("wet_bulb");
  expect(REGISTER_KEYS).toContain("wind_gust");
  expect(REGISTER_KEYS).not.toContain("date_time");
  expect(FIELD_LABELS.time_utc).toBe("Date-Time GMT (YYGG)");
  expect(FIELD_LABELS.wind_gust).toBe("Gust (fmfm)");
});

it("numbers the columns like the paper register, 1 to 65", () => {
  const numbers = REGISTER_SECTIONS.flatMap((section) =>
    section.columns.flatMap((column) => (column.no ? [column.no] : []))
  );
  expect(Math.max(...numbers)).toBe(65);
  expect(new Set(numbers).size).toBe(numbers.length);
  // Every paper column is built, including 17 (barometer as read).
  const missing = Array.from({ length: 65 }, (_, i) => i + 1).filter(
    (n) => !numbers.includes(n)
  );
  expect(missing).toEqual([]);
});

it("keys the barometer as read in column 17 and the 909 group and time marks", () => {
  expect(find("barometer_reading").no).toBe(17);
  expect(REGISTER_KEYS).toContain("barometer_reading");
  expect(REGISTER_KEYS).toContain("s3_group_909");
  expect(find("s3_special_phenomena")).toMatchObject({
    no: 63,
    upper: { key: "s3_group_909" },
  });
  expect(TIME_MARKS.map((mark) => mark.key)).toEqual([
    "time_mark_anemograph",
    "time_mark_barograph",
    "time_mark_rain_recorder",
    "time_mark_thermohygrograph",
  ]);
  for (const mark of TIME_MARKS) expect(REGISTER_KEYS).toContain(mark.key);
});

it("types visibility in kilometres above a calculated VV cell", () => {
  const visibility = find("visibility");
  expect(visibility.upper?.key).toBe("visibility_km");
  expect(visibility.computed).toBe(true);
  expect(REGISTER_KEYS).toContain("visibility_km");
  expect(FIELD_LABELS.visibility_km).toBe("Visibility in km");
});

it("calculates dew point (both cells) and relative humidity, never keying them", () => {
  const calculated = REGISTER_FIELDS.filter((column) => column.computed).map(
    (column) => column.id
  );
  expect(calculated).toEqual([
    "visibility",
    "air_temp:sign",
    "dew_point:sign",
    "dew_point:digits",
    "relative_humidity",
    "s3_max_temp:sign",
    "s3_min_temp:sign",
  ]);
  // The wet bulb stays an entry above the dew point.
  expect(find("dew_point:digits").upper?.key).toBe("wet_bulb");
});

it("takes the sign digit alone, or after its indicator as on paper", () => {
  const sign = find("s3_baro_change_24h:sign");
  for (const text of ["8", "58"]) {
    expect(cellUpdates(sign, text, { s3_baro_change_24h: "012" })).toEqual([
      ["s3_baro_change_24h", "8012"],
    ]);
  }
  expect(signDigit(sign, { s3_baro_change_24h: "8012" })).toBe("8");
  expect(signDigit(sign, { s3_baro_change_24h: "012" })).toBe("");
});

it("hints both digits of the 24 h pressure change j1 in the sign cell", () => {
  expect(find("s3_baro_change_24h:sign").signed?.example).toBe("8/9");
  expect(find("air_temp:sign").signed?.example).toBe("0");
});
