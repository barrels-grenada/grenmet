import { workOrderMeSchema } from "@barrelsgd/api-client";
import { beforeEach, expect, it, vi } from "vitest";

const getSession = vi.hoisted(() => vi.fn());
const membershipFor = vi.hoisted(() => vi.fn());
const orgRequest = vi.hoisted(() => vi.fn());
const rightsOf = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({ getSession }));
vi.mock("@/lib/actions", () => ({ membershipFor }));
vi.mock("@/lib/api", () => ({ orgRequest }));
vi.mock("@/lib/fleet/data", () => ({ rightsOf }));

const passMe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/passes/data", () => ({ passMe }));

const guardingMe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/guarding/data", () => ({ guardingMe }));

const tenancyMe = vi.hoisted(() => vi.fn());
vi.mock("@/lib/tenancies/data", () => ({ tenancyMe }));

const budgetOn = vi.hoisted(() => vi.fn());
vi.mock("@/lib/budget/switch", () => ({ budgetOn }));

const budgetAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/budget/data", () => ({ budgetAccess }));

const purchaseAccess = vi.hoisted(() => vi.fn());
vi.mock("@/lib/purchase/data", () => ({ purchaseAccess }));

import { fieldMenu, NO_FIELD_WORK } from "./field-menu";

beforeEach(() => {
  vi.resetAllMocks();
  getSession.mockResolvedValue({ accessToken: "tok" });
  membershipFor.mockResolvedValue({ organisation: { id: "org_1" } });
  orgRequest.mockRejectedValue(new Error("403"));
  rightsOf.mockRejectedValue(new Error("403"));
  passMe.mockRejectedValue(new Error("403"));
  guardingMe.mockRejectedValue(new Error("403"));
  tenancyMe.mockRejectedValue(new Error("403"));
  budgetOn.mockResolvedValue(true);
  purchaseAccess.mockRejectedValue(new Error("404"));
  budgetAccess.mockRejectedValue(new Error("403"));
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

it("offers vehicles with the right, and keys to every member: anybody can hold one", async () => {
  rightsOf.mockResolvedValue(new Set(["fleet.vehicles.read"]));
  expect(await fieldMenu("gaa")).toEqual({
    ...NO_FIELD_WORK,
    keys: true,
    vehicles: true,
  });
  rightsOf.mockResolvedValue(new Set());
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, keys: true });
});

it("offers passes to who can apply or works with them", async () => {
  passMe.mockResolvedValue({ can: ["passes.applications.submit"] });
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, passes: true });
});

it("offers tenants to everybody with a tenancy role", async () => {
  tenancyMe.mockResolvedValue({ can: ["tenancies.templates.read"] });
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, tenancies: true });
});

it("offers the budget to who may read requests", async () => {
  budgetAccess.mockResolvedValue({ can_read_budget_requests: true });
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, budget: true });
  budgetAccess.mockResolvedValue({
    can_manage_budget_deputy: true,
    can_read_budget_requests: false,
  });
  expect(await fieldMenu("gaa-2")).toEqual({ ...NO_FIELD_WORK, budget: true });
  budgetAccess.mockResolvedValue({
    can_manage_budget_deputy: false,
    can_read_budget_requests: false,
  });
  expect(await fieldMenu("mbia")).toEqual(NO_FIELD_WORK);
});

it("hides only Budget when its switch is off", async () => {
  budgetOn.mockResolvedValue(false);
  passMe.mockResolvedValue({ can: ["passes.applications.submit"] });
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, passes: true });
  expect(budgetAccess).not.toHaveBeenCalled();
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
    const never = new Promise<never>(() => undefined);
    orgRequest.mockReturnValue(never);
    guardingMe.mockReturnValue(never);
    budgetAccess.mockReturnValue(never);
    passMe.mockResolvedValue({ can: ["passes.applications.submit"] });
    rightsOf.mockResolvedValue(new Set(["fleet.vehicles.read"]));
    const menu = fieldMenu("slow");
    await vi.advanceTimersByTimeAsync(1500);
    // Only the slow ones are missing.
    expect(await menu).toEqual({
      ...NO_FIELD_WORK,
      keys: true,
      passes: true,
      vehicles: true,
    });
    membershipFor.mockReturnValue(never);
    const nothing = fieldMenu("slower");
    await vi.advanceTimersByTimeAsync(1500);
    expect(await nothing).toEqual(NO_FIELD_WORK);
  } finally {
    vi.useRealTimers();
  }
});

it("offers Security to who may see the board, not to an owner without a role", async () => {
  guardingMe.mockResolvedValue({ can: ["guarding.board.read"] });
  expect(await fieldMenu("gaa")).toEqual({ ...NO_FIELD_WORK, security: true });
  guardingMe.mockResolvedValue({ can: ["guarding.team.manage"] });
  expect(await fieldMenu("mbia")).toEqual(NO_FIELD_WORK);
});

it("offers purchase orders only when its API admits the account", async () => {
  purchaseAccess.mockResolvedValueOnce({ data: [] });
  expect(await fieldMenu("fictional")).toEqual({
    ...NO_FIELD_WORK,
    purchases: true,
  });
  purchaseAccess.mockRejectedValueOnce(new Error("403"));
  expect(await fieldMenu("fictional")).toEqual(NO_FIELD_WORK);
  expect(await fieldMenu("fictional")).toEqual(NO_FIELD_WORK);
});
