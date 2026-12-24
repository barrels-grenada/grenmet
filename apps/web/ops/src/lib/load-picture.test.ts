import { beforeEach, describe, expect, it, vi } from "vitest";

const getPicture = vi.fn();
const loadPublicWarnings = vi.fn();
vi.mock("@/lib/api", async (original) => ({
  ...(await original<typeof import("@/lib/api")>()),
  getPicture: (...args: unknown[]) => getPicture(...args),
  listMyMemberships: () =>
    Promise.resolve([
      {
        organisation: { id: "o1", name: "Airport", slug: "gaa" },
        status: "active",
      },
    ]),
}));
vi.mock("@/lib/load-public-warnings", () => ({
  loadPublicWarnings: () => loadPublicWarnings(),
}));

import { OpsApiError } from "@/lib/api";
import { loadPicture } from "@/lib/load-picture";

const picture = {
  organisation_id: "o1",
  generated_at: "2026-12-24T16:00:00Z",
  sections: [],
};

beforeEach(() => {
  getPicture.mockResolvedValue(picture);
  loadPublicWarnings.mockResolvedValue({ status: "unavailable" });
});

describe("loadPicture", () => {
  it("still gives the picture when the public warnings cannot be read, and says so", async () => {
    expect(await loadPicture("token-01", "gaa")).toEqual({
      kind: "ok",
      organisationName: "Airport",
      picture: { ...picture, public_warnings: { status: "unavailable" } },
    });
  });

  it("gives nothing to a person without access", async () => {
    getPicture.mockRejectedValue(new OpsApiError(403, "No access"));
    expect(await loadPicture("token-01", "gaa")).toEqual({ kind: "no-access" });
  });
});
