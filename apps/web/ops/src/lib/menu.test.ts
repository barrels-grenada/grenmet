import { beforeEach, describe, expect, it, vi } from "vitest";

const orgRequest = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
const hasSafety = vi.hoisted(() => vi.fn());
vi.mock("@/lib/api", () => ({ orgRequest }));
vi.mock("@/lib/actions", () => ({ membershipFor }));
vi.mock("@/lib/safety/load", () => ({ hasSafety }));

import { menuFor } from "./menu";

beforeEach(() => {
  vi.resetAllMocks();
  membershipFor.mockResolvedValue({ organisation: { id: "org_1" } });
  hasSafety.mockResolvedValue(false);
});

describe("the menu", () => {
  it("shows Requests to a person who may read them", async () => {
    orgRequest.mockResolvedValue({ data: [], count: 0 });
    expect(await menuFor("tok", "gaa")).toEqual({
      requests: true,
      safety: false,
    });
    expect(orgRequest.mock.calls[0]?.slice(0, 2)).toEqual(["tok", "org_1"]);
  });

  it("hides Requests when the API refuses or does not answer", async () => {
    orgRequest.mockRejectedValue(new Error("403"));
    expect((await menuFor("tok", "gaa")).requests).toBe(false);
  });

  it("hides Requests outside the organisation", async () => {
    membershipFor.mockResolvedValue(undefined);
    expect((await menuFor("tok", "other")).requests).toBe(false);
    expect(orgRequest).not.toHaveBeenCalled();
  });
});
