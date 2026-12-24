import { beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
const send = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ membershipFor }));
vi.mock("@/lib/api", () => ({ send }));

import { fieldMenu, NO_FIELD_WORK } from "./field-menu";

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  membershipFor.mockResolvedValue({ organisation: { id: "org_1" } });
});

it("offers inspections to a person who may read the checklists", async () => {
  send.mockResolvedValue({ data: [], count: 0 });
  expect(await fieldMenu("gaa")).toEqual({ inspections: true });
  expect(send).toHaveBeenCalledWith("tok", "org_1", expect.any(Function));
});

it("offers nothing without an answer, a membership or a session", async () => {
  send.mockRejectedValue(new Error("403"));
  expect(await fieldMenu("gaa")).toEqual(NO_FIELD_WORK);
  membershipFor.mockResolvedValue(null);
  expect(await fieldMenu("other")).toEqual(NO_FIELD_WORK);
  getSession.mockResolvedValue(null);
  expect(await fieldMenu("third")).toEqual(NO_FIELD_WORK);
  expect(send).toHaveBeenCalledTimes(1);
});
