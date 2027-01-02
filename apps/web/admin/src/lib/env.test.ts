// @vitest-environment node
import { afterEach, describe, expect, it, vi } from "vitest";

async function hrAppUrl(value: string) {
  vi.stubEnv("SKIP_ENV_VALIDATION", "");
  vi.stubEnv("HR_APP_URL", value);
  vi.resetModules();
  return (await import("@/lib/env")).env.HR_APP_URL;
}

describe("HR_APP_URL", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("counts an empty value as not set, as in the example file", async () => {
    await expect(hrAppUrl("")).resolves.toBe("http://localhost:3016");
  });

  it("keeps a given address and refuses one that is none", async () => {
    await expect(hrAppUrl("https://hr.example.com")).resolves.toBe(
      "https://hr.example.com"
    );
    vi.spyOn(console, "error").mockImplementation(() => undefined);
    await expect(hrAppUrl("nowhere")).rejects.toThrow();
  });
});
