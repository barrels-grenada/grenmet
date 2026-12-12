import { afterEach, describe, expect, it, vi } from "vitest";

vi.mock("server-only", () => ({}));
const authApiFetch = vi.hoisted(() => vi.fn());
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch }));
vi.mock("./auth-config", () => ({ getAuthConfig: () => ({}) }));
const reportError = vi.hoisted(() => vi.fn());
vi.mock("./report-error", () => ({ reportError }));

import { currentTermsVersions } from "./terms-versions";

afterEach(() => vi.resetAllMocks());

describe("currentTermsVersions", () => {
  it("returns the two versions the API reports", async () => {
    authApiFetch.mockResolvedValue({
      privacy_version: "2031-02-03",
      terms_version: "2031-01-02",
    });
    expect(await currentTermsVersions()).toEqual({
      privacy_version: "2031-02-03",
      terms_version: "2031-01-02",
    });
  });

  it("returns nothing, and reports, when the API cannot be asked", async () => {
    authApiFetch.mockRejectedValue(new Error("down"));
    expect(await currentTermsVersions()).toEqual({});
    expect(reportError).toHaveBeenCalledOnce();
  });
});
