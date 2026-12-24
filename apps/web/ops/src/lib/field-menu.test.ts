import { beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
const orgRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ membershipFor }));
vi.mock("@/lib/api", () => ({ orgRequest }));

import { fieldMenu, NO_FIELD_WORK } from "./field-menu";

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  membershipFor.mockResolvedValue({ organisation: { id: "org_1" } });
});

it("offers inspections to a person who may read them", async () => {
  orgRequest.mockResolvedValue({ can: ["inspections.inspections.read"] });
  expect(await fieldMenu("gaa")).toEqual({ inspections: true });
});

it("offers nothing to a member without the key", async () => {
  orgRequest.mockResolvedValue({ can: [] });
  expect(await fieldMenu("gaa")).toEqual(NO_FIELD_WORK);
});

it("offers nothing without an answer, a membership or a session", async () => {
  orgRequest.mockRejectedValue(new Error("403"));
  expect(await fieldMenu("gaa")).toEqual(NO_FIELD_WORK);
  membershipFor.mockResolvedValue(null);
  expect(await fieldMenu("other")).toEqual(NO_FIELD_WORK);
  getSession.mockResolvedValue(null);
  expect(await fieldMenu("third")).toEqual(NO_FIELD_WORK);
  expect(orgRequest).toHaveBeenCalledTimes(1);
});
