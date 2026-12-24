import { afterEach, expect, it, vi } from "vitest";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.resetModules();
});

it("links to the weather site of this environment", async () => {
  vi.stubEnv("NEXT_PUBLIC_GMS_APP_URL", "https://weather.staging.barrels.gd");
  vi.resetModules();
  const { ALERTS_URL, FORECAST_URL } = await import("./weather-links");
  expect(ALERTS_URL).toBe("https://weather.staging.barrels.gd/alerts");
  expect(FORECAST_URL).toBe("https://weather.staging.barrels.gd/weather");
});

it("links to the public site without the setting", async () => {
  vi.stubEnv("NEXT_PUBLIC_GMS_APP_URL", undefined);
  vi.resetModules();
  const { ALERTS_URL } = await import("./weather-links");
  expect(ALERTS_URL).toBe("https://weather.barrels.gd/alerts");
});
