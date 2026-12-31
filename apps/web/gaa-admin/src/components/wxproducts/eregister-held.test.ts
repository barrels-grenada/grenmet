import { describe, expect, it } from "vitest";
import { holdsValues, sameBody } from "./eregister-held";

describe("holdsValues", () => {
  const values = { air_temp: "0254", wind_dir: "07" };
  const settings = {
    qfeOffsetHpa: 0.3,
    qnhOffsetHpa: 0.1,
    seaLevelOffsetHpa: 1,
    totalCorrectionHpa: 0,
  };
  const reloaded = {
    ...values,
    barometer_reading: "1012.8",
    dew_point: "",
    msl_pressure: "",
    relative_humidity: "",
    station_pressure: "",
    visibility: "",
    visibility_km: "10",
    wet_bulb: "0254",
  };
  const stored = {
    ...reloaded,
    dew_point: "0254",
    msl_pressure: "0138",
    relative_humidity: "100",
    station_pressure: "0128",
    visibility: "60",
  };

  it("matches the calculated readings after a reload only with the station amounts", () => {
    expect(holdsValues(stored, reloaded, null)).toBe(false);
    expect(holdsValues(stored, reloaded, settings)).toBe(true);
  });

  it("distinguishes a changed reading from an empty calculated field", () => {
    expect(holdsValues(stored, reloaded, settings)).toBe(true);
    expect(
      holdsValues(stored, { ...reloaded, visibility: "61" }, settings)
    ).toBe(false);
    expect(
      holdsValues(stored, { ...reloaded, air_temp: "0255" }, settings)
    ).toBe(false);
    expect(
      holdsValues({ ...stored, msl_pressure: "0139" }, reloaded, settings)
    ).toBe(false);
  });

  it("is true when the record holds exactly these values, whatever its bookkeeping keys", () => {
    expect(
      holdsValues({ ...values, source: "eregister-workbook" }, values)
    ).toBe(true);
  });

  it("is false when any value differs", () => {
    expect(holdsValues({ air_temp: "0255", wind_dir: "07" }, values)).toBe(
      false
    );
  });

  it("takes a temperature with sign 0 for the same reading as without it", () => {
    expect(holdsValues(values, { ...values, air_temp: "254" })).toBe(true);
    expect(holdsValues(values, { ...values, air_temp: "1254" })).toBe(false);
    expect(sameBody({ s3_max_temp: "295" }, { s3_max_temp: "0295" })).toBe(
      true
    );
    // Only temperatures have such a sign.
    expect(sameBody({ rain_24h: "012" }, { rain_24h: "0012" })).toBe(false);
  });

  it("is false when a value is missing from the record", () => {
    expect(holdsValues({ air_temp: "0254" }, values)).toBe(false);
  });

  it("is false when the record holds a filled-in value the form does not", () => {
    expect(holdsValues({ ...values, rain_24h: "0012" }, values)).toBe(false);
  });

  it("ignores empty values on the record", () => {
    expect(holdsValues({ ...values, rain_24h: "" }, values)).toBe(true);
  });

  it("is false for a record without a body", () => {
    expect(holdsValues(undefined, values)).toBe(false);
  });
});
