import { beforeEach, describe, expect, it, vi } from "vitest";
import { saveStaffBalance, saveStaffService } from "@/lib/hr-setup-baseline";
import { loadOrganisationStaff } from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveBalanceAction, saveServiceAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-staff", () => ({ loadOrganisationStaff: vi.fn() }));
vi.mock("@/lib/hr-setup-baseline", () => ({
  saveStaffBalance: vi.fn(),
  saveStaffService: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const PERSON = {
  user_id: "u-1",
  department_id: "ops",
  grade_id: "g-1",
} as never;
const OK = { ok: true as const, value: { message: "ok" } };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const SERVICE = {
  employeeNumber: "E1",
  employmentType: "FULL_TIME",
  start: "2020-01-15",
  continuous: "",
  probationEnd: "2020-07-15",
  probationDone: "",
  source: "",
};
const BALANCE = {
  leaveType: "VACATION",
  balance: "12.5",
  reason: "Opening balance",
};

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadOrganisationStaff)
    .mockReset()
    .mockResolvedValue({ ok: true, staff: [PERSON] });
  vi.mocked(saveStaffService).mockReset().mockResolvedValue(OK);
  vi.mocked(saveStaffBalance).mockReset().mockResolvedValue(OK);
});

describe("saveServiceAction", () => {
  it("saves with the person's own record and the checked organisation", async () => {
    expect(await saveServiceAction("gaa", "u-1", IDLE, form(SERVICE))).toEqual({
      status: "done",
      message: "Service details saved.",
    });
    expect(saveStaffService).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      PERSON,
      expect.objectContaining({
        startDate: "2020-01-15",
        continuousServiceDate: null,
        employmentType: "FULL_TIME",
      })
    );
  });
  it("refuses a foreign slug and a person who is not in the list", async () => {
    expect(
      (await saveServiceAction("gaa", "u-9", IDLE, form(SERVICE))).message
    ).toBe("This person is not in this organisation.");
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect(
      (await saveServiceAction("other", "u-1", IDLE, form(SERVICE))).status
    ).toBe("error");
    expect(saveStaffService).not.toHaveBeenCalled();
  });
  it("is plain when the staff list is forbidden or fails", async () => {
    vi.mocked(loadOrganisationStaff).mockResolvedValueOnce({
      ok: false,
      reason: "not-admin",
    });
    expect(
      (await saveServiceAction("gaa", "u-1", IDLE, form(SERVICE))).message
    ).toContain("cannot change");
    vi.mocked(loadOrganisationStaff).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveServiceAction("gaa", "u-1", IDLE, form(SERVICE))).message
    ).toContain("could not check");
  });
  it("shows a refusal and a failure", async () => {
    vi.mocked(saveStaffService).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Probation cannot end before it starts",
    });
    expect(
      (await saveServiceAction("gaa", "u-1", IDLE, form(SERVICE))).message
    ).toBe("Probation cannot end before it starts");
    vi.mocked(saveStaffService).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveServiceAction("gaa", "u-1", IDLE, form(SERVICE))).message
    ).toContain("could not save this service details");
  });
  it.each([
    ["an impossible date", { start: "2020-02-31" }],
    ["an unknown employment type", { employmentType: "VOLUNTEER" }],
  ])("rejects %s before any call", async (_name, patch) => {
    const state = await saveServiceAction(
      "gaa",
      "u-1",
      IDLE,
      form({ ...SERVICE, ...patch })
    );
    expect(state.status).toBe("error");
    expect(saveStaffService).not.toHaveBeenCalled();
  });
});

describe("saveBalanceAction", () => {
  it("records a balance for a person in the list", async () => {
    expect(
      (await saveBalanceAction("gaa", "u-1", IDLE, form(BALANCE))).status
    ).toBe("done");
    expect(saveStaffBalance).toHaveBeenCalledWith("tok-1", "u-1", {
      balance: 12.5,
      leaveType: "VACATION",
      reason: "Opening balance",
    });
  });
  it("refuses a foreign person or slug, and a leave type outside the list", async () => {
    expect(
      (await saveBalanceAction("gaa", "u-9", IDLE, form(BALANCE))).status
    ).toBe("error");
    expect(
      (
        await saveBalanceAction(
          "gaa",
          "u-1",
          IDLE,
          form({ ...BALANCE, leaveType: "PROFESSIONAL_APPOINTMENT" })
        )
      ).status
    ).toBe("error");
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect(
      (await saveBalanceAction("other", "u-1", IDLE, form(BALANCE))).status
    ).toBe("error");
    expect(saveStaffBalance).not.toHaveBeenCalled();
  });
  it.each([
    ["a negative balance", { balance: "-1" }],
    ["no reason", { reason: "" }],
    ["text for a balance", { balance: "lots" }],
  ])("rejects %s before any call", async (_name, patch) => {
    expect(
      (
        await saveBalanceAction(
          "gaa",
          "u-1",
          IDLE,
          form({ ...BALANCE, ...patch })
        )
      ).status
    ).toBe("error");
    expect(saveStaffBalance).not.toHaveBeenCalled();
  });
  it("shows a refusal and a failure", async () => {
    vi.mocked(saveStaffBalance).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Locked",
    });
    expect(
      (await saveBalanceAction("gaa", "u-1", IDLE, form(BALANCE))).message
    ).toBe("Locked");
    vi.mocked(saveStaffBalance).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveBalanceAction("gaa", "u-1", IDLE, form(BALANCE))).message
    ).toContain("could not save this leave balance");
  });
});
