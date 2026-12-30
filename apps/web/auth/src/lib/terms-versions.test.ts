import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const fetchApi = vi.hoisted(() => vi.fn());
vi.mock("next/headers", () => ({
  headers: () => Promise.resolve(new Headers()),
}));
vi.mock("./auth-config", () => ({
  getAuthConfig: () => ({
    authApiBaseUrl: "https://api.test",
    authApiPrefix: "/api/v1",
  }),
}));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("./report-error", () => ({ reportError }));

import { currentTermsVersions } from "./terms-versions";

beforeEach(() => vi.stubGlobal("fetch", fetchApi));
afterEach(() => {
  vi.resetAllMocks();
  vi.unstubAllGlobals();
});

describe("currentTermsVersions", () => {
  it("returns the two versions the API reports", async () => {
    fetchApi.mockResolvedValue(
      Response.json({
        privacy_version: "2031-02-03",
        terms_version: "2031-01-02",
      })
    );
    expect(await currentTermsVersions()).toEqual({
      privacy_version: "2031-02-03",
      terms_version: "2031-01-02",
    });
    expect(String(fetchApi.mock.calls[0]?.[0])).toBe(
      "https://api.test/api/v1/auth/terms/current"
    );
  });

  it("returns nothing, and reports, when the API cannot be asked", async () => {
    fetchApi.mockRejectedValue(new Error("down"));
    expect(await currentTermsVersions()).toEqual({});
    expect(reportError).toHaveBeenCalledOnce();
  });
});
