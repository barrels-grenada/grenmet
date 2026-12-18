import { beforeEach, describe, expect, it, vi } from "vitest";

const resolveOrgContext = vi.fn();
const reportError = vi.fn();
const capabilities = vi.fn();

vi.mock("server-only", () => ({}));
vi.mock("./org-context", () => ({
  resolveOrgContext: () => resolveOrgContext(),
}));
vi.mock("@/lib/report-error", () => ({
  reportError: (...args: unknown[]) => reportError(...args),
}));
vi.mock("@/lib/api", () => ({ apiOptions: () => ({}) }));
vi.mock("@barrelsgd/api-client", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@barrelsgd/api-client")>()),
  organisationsMyTeamCapabilities: (...a: unknown[]) => capabilities(...a),
}));

const { canScanDoors } = await import("./scan-access");

beforeEach(() => {
  vi.clearAllMocks();
  resolveOrgContext.mockResolvedValue({
    ok: true,
    accessToken: "token-one",
    organisationId: "org-harbour-01",
  });
});

describe("canScanDoors", () => {
  it.each([true, false])("returns what the API says (%s)", async (held) => {
    capabilities.mockReturnValue({
      unwrap: () => Promise.resolve({ can_scan_doors: held }),
    });
    expect(await canScanDoors()).toBe(held);
    expect(capabilities).toHaveBeenCalledWith(
      expect.objectContaining({
        headers: { "X-Barrels-Organisation": "org-harbour-01" },
      })
    );
  });

  it("is null when signed out or without an organisation", async () => {
    resolveOrgContext.mockResolvedValue({ ok: false, reason: "signed-out" });
    expect(await canScanDoors()).toBeNull();
    expect(capabilities).not.toHaveBeenCalled();
  });

  it("is null and reported when the API fails", async () => {
    capabilities.mockReturnValue({
      unwrap: () => Promise.reject(new Error("x")),
    });
    expect(await canScanDoors()).toBeNull();
    expect(reportError).toHaveBeenCalled();
  });
});
