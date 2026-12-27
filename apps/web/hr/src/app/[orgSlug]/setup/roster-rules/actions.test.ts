import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  clearDepartmentRuleSet,
  saveDepartmentRuleSet,
  saveOrganisationRuleSet,
} from "@/lib/hr-setup-roster-rules";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { clearDepartmentRulesAction, saveRuleSetAction } from "./actions";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("next/navigation", () => ({
  redirect: (to: string) => {
    throw new Error(`redirect ${to}`);
  },
}));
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
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-setup-roster-rules", () => ({
  clearDepartmentRuleSet: vi.fn(),
  saveDepartmentRuleSet: vi.fn(),
  saveOrganisationRuleSet: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SAVED = { ok: true as const, value: {} as never };

const VALUES: Record<string, string> = {
  work_pattern: "ROTATION",
  worker_type: "SHIFT",
  max_consecutive_shifts: "6",
  min_days_off_after_run: "2",
  shift_daily_hours: "8",
  shift_weekly_hours: "40",
  non_shift_daily_hours: "",
  non_shift_weekly_hours: "",
  weekend_window_weeks: "",
  notice_days: "",
  weekday_first_hours: "4",
  weekday_first_rate: "1.5",
  weekday_after_rate: "2",
  saturday_window_start: "06:00",
  saturday_window_end: "12:00",
  saturday_window_rate: "1.5",
  saturday_after_rate: "2",
  rest_day_first_hours: "8",
  rest_day_first_rate: "2",
  rest_day_after_rate: "3",
  after_midnight_rate: "1.5",
  overtime_bands_enabled: "on",
};

function form(values: Record<string, string> = VALUES) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadSetupDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      departments: [
        { id: "ops", organisation_id: "org-1", code: "ops", name: "Ops" },
      ],
    });
  vi.mocked(saveOrganisationRuleSet).mockReset().mockResolvedValue(SAVED);
  vi.mocked(saveDepartmentRuleSet).mockReset().mockResolvedValue(SAVED);
  vi.mocked(clearDepartmentRuleSet)
    .mockReset()
    .mockResolvedValue({ ok: true, value: true });
});

describe("saveRuleSetAction", () => {
  it("saves the organisation default with the checked organisation's id", async () => {
    expect(await saveRuleSetAction("gaa", "", IDLE, form())).toEqual({
      status: "done",
      message: "Roster rules saved.",
    });
    expect(saveOrganisationRuleSet).toHaveBeenCalledWith(
      "tok-1",
      "org-1",
      expect.objectContaining({
        max_consecutive_shifts: 6,
        non_shift_daily_hours: null,
        overtime_bands_enabled: true,
        saturday_window_start: "06:00",
      })
    );
    expect(saveDepartmentRuleSet).not.toHaveBeenCalled();
  });

  it("saves a department's own rules for one of the organisation's departments", async () => {
    await saveRuleSetAction("gaa", "ops", IDLE, form());
    expect(saveDepartmentRuleSet).toHaveBeenCalledWith(
      "tok-1",
      "ops",
      expect.anything()
    );
  });

  it("refuses a foreign slug, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect((await saveRuleSetAction("other", "", IDLE, form())).status).toBe(
      "error"
    );
    expect(loadSetupDepartments).not.toHaveBeenCalled();
    expect(saveOrganisationRuleSet).not.toHaveBeenCalled();
  });

  it("refuses a department of another organisation, calling no save", async () => {
    const state = await saveRuleSetAction("gaa", "foreign", IDLE, form());
    expect(state).toEqual({
      status: "error",
      message: "This department is not in this organisation.",
    });
    expect(saveDepartmentRuleSet).not.toHaveBeenCalled();
  });

  it("says plainly when the departments cannot be read or are forbidden", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveRuleSetAction("gaa", "ops", IDLE, form())).message
    ).toContain("could not check");
    vi.mocked(loadSetupDepartments).mockResolvedValueOnce({
      ok: false,
      reason: "not-admin",
    });
    expect(
      (await saveRuleSetAction("gaa", "ops", IDLE, form())).message
    ).toContain("cannot change");
    expect(saveDepartmentRuleSet).not.toHaveBeenCalled();
  });

  it("shows the API's refusal and a failure plainly", async () => {
    vi.mocked(saveOrganisationRuleSet).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Insufficient permission",
    });
    expect(await saveRuleSetAction("gaa", "", IDLE, form())).toEqual({
      status: "error",
      message: "Insufficient permission",
    });
    vi.mocked(saveOrganisationRuleSet).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveRuleSetAction("gaa", "", IDLE, form())).message
    ).toContain("could not save this roster rules");
  });

  it.each([
    ["a rate below 1", { weekday_first_rate: "0.5" }],
    ["a bad time", { saturday_window_start: "6am" }],
    ["a Saturday window that ends first", { saturday_window_end: "05:00" }],
    ["a fractional shift count", { max_consecutive_shifts: "2.5" }],
    ["a missing required rate", { weekday_after_rate: "" }],
    ["an unknown work pattern", { work_pattern: "NIGHTS" }],
  ])("rejects %s before any call", async (_name, patch) => {
    const state = await saveRuleSetAction(
      "gaa",
      "",
      IDLE,
      form({ ...VALUES, ...patch })
    );
    expect(state.status).toBe("error");
    expect(saveOrganisationRuleSet).not.toHaveBeenCalled();
  });
});

describe("clearDepartmentRulesAction", () => {
  it("returns an own department to the organisation rules", async () => {
    const state = await clearDepartmentRulesAction("gaa", "ops", IDLE, form());
    expect(state.status).toBe("done");
    expect(clearDepartmentRuleSet).toHaveBeenCalledWith("tok-1", "ops");
  });
  it("refuses a foreign slug and a foreign department", async () => {
    expect(
      (await clearDepartmentRulesAction("gaa", "foreign", IDLE, form())).status
    ).toBe("error");
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect(
      (await clearDepartmentRulesAction("other", "ops", IDLE, form())).status
    ).toBe("error");
    expect(clearDepartmentRuleSet).not.toHaveBeenCalled();
  });
  it("shows a refusal", async () => {
    vi.mocked(clearDepartmentRuleSet).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "No",
    });
    expect(
      await clearDepartmentRulesAction("gaa", "ops", IDLE, form())
    ).toEqual({ status: "error", message: "No" });
  });
});

describe("the way back from a refused post", () => {
  const DEPARTMENT = "0b0f3c52-6c1a-4c43-9a55-1d1f5a3c9f10";

  it.each([
    [DEPARTMENT, `/gaa/setup/roster-rules/${DEPARTMENT}`],
    ["gaa-operations", "/gaa/setup/roster-rules/gaa-operations"],
    ["../../staff", "/gaa/setup/roster-rules"],
    ["", "/gaa/setup/roster-rules"],
  ])("from %j leads to %s", async (id, back) => {
    const data = form();
    data.set("page_account", "somebody-else");
    await expect(saveRuleSetAction("gaa", id, IDLE, data)).rejects.toThrow(
      `redirect /auth/not-done?${new URLSearchParams({ back })}`
    );
  });
});
