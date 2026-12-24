import { beforeEach, describe, expect, it, vi } from "vitest";

const asked = vi.hoisted(() => vi.fn());
vi.mock("server-only", () => ({}));
vi.mock("@/lib/api", async () => {
  const actual = await vi.importActual<typeof import("@/lib/api")>("@/lib/api");
  const client = createFetch({
    baseURL: "https://api.test",
    transport: ({ url }) => {
      const { pathname, searchParams } = new URL(url);
      if (pathname.endsWith("/findings")) {
        asked(Object.fromEntries(searchParams));
        return Promise.resolve(Response.json({ count: 0 }));
      }
      // Work orders are off for this organisation.
      return Promise.resolve(
        pathname.includes("workorders")
          ? Response.json({ detail: "Off" }, { status: 403 })
          : Response.json({ can: ["inspections.findings.read"] })
      );
    },
  });
  const orgRequest: typeof actual.orgRequest = async (
    _token,
    _organisation,
    _parser,
    operation
  ) => (await operation(client)) as never;
  return { ...actual, orgRequest };
});
vi.mock("@/lib/actions", async () => {
  const actual =
    await vi.importActual<typeof import("@/lib/actions")>("@/lib/actions");
  const organisation = { id: "org_1", name: "Example Airport" };
  return { ...actual, membershipFor: () => Promise.resolve({ organisation }) };
});

import { createFetch } from "@barrelsgd/api-client";
import { loadFindings } from "@/lib/inspections/findings";

beforeEach(() => asked.mockReset());

describe("asking for the open findings", () => {
  it.each([
    [{ kind: "all" as const }, {}],
    [{ kind: "at" as const, name: "Gate 4 & 5" }, { location: "Gate 4 & 5" }],
    [{ kind: "none" as const }, { no_location: "true" }],
  ])("sends the place %j", async (place, query) => {
    await expect(
      loadFindings("tok", "gaa", { page: 3, place })
    ).resolves.toMatchObject({
      data: { count: 0, reads: { orders: false, persons: false } },
      kind: "ok",
    });
    expect(asked).toHaveBeenCalledWith({
      open_only: "true",
      page: "3",
      size: "50",
      ...query,
    });
  });
});
