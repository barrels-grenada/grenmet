import { workOrderMeSchema } from "@barrelsgd/api-client";
import { beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
const orgRequest = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ membershipFor }));
vi.mock("@/lib/api", () => ({ orgRequest }));

import { fieldMenu, fieldMenuSoon, NO_FIELD_WORK } from "./field-menu";

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  membershipFor.mockResolvedValue({ organisation: { id: "org_1" } });
  orgRequest.mockRejectedValue(new Error("403"));
});

it("offers what the person may read, also when the other products are off", async () => {
  orgRequest.mockImplementation((_token, _org, schema) =>
    schema === workOrderMeSchema
      ? Promise.resolve({ can: ["workorders.orders.read"] })
      : Promise.reject(new Error("403"))
  );
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, work: true });
  orgRequest.mockResolvedValue({ can: ["inspections.inspections.read"] });
  expect(await fieldMenu("mbia")).toEqual({
    ...NO_FIELD_WORK,
    inspections: true,
  });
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
  expect(orgRequest).toHaveBeenCalledTimes(2);
});

it("does not hold up the page when the answer is slow", async () => {
  vi.useFakeTimers();
  try {
    orgRequest.mockReturnValue(new Promise(() => undefined));
    const menu = fieldMenuSoon("slow");
    await vi.advanceTimersByTimeAsync(1500);
    expect(await menu).toEqual(NO_FIELD_WORK);
  } finally {
    vi.useRealTimers();
  }
});
