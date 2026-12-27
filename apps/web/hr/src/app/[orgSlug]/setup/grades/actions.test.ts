import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSetupDepartments } from "@/lib/hr-setup";
import { saveGrade } from "@/lib/hr-setup-grades";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveGradeAction } from "./actions";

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
vi.mock("@/lib/hr-staff", () => ({ loadOrganisationGrades: vi.fn() }));
vi.mock("@/lib/hr-setup", () => ({ loadSetupDepartments: vi.fn() }));
vi.mock("@/lib/hr-setup-grades", () => ({ saveGrade: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const UUID = /^[0-9a-f-]{36}$/u;
const IDLE = { status: "idle" as const, message: "" };
const DEPARTMENTS = [
  { id: "dep-1", organisation_id: "org-1", code: "ops", name: "Operations" },
];
const GRADE = {
  id: "grade-1",
  department_id: "dep-1",
  code: "A",
  label: "Officer",
  rank: 1,
  is_active: true,
};
const SAVED = { ok: true as const, value: { ...GRADE, label: "Officer" } };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = { code: "ao1", label: "Officer", rank: "2" };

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
    .mockResolvedValue({ ok: true, departments: DEPARTMENTS });
  vi.mocked(loadOrganisationGrades)
    .mockReset()
    .mockResolvedValue({ ok: true, grades: [GRADE] });
  vi.mocked(saveGrade).mockReset().mockResolvedValue(SAVED);
});

describe("saveGradeAction", () => {
  it("adds a grade in a department of the checked organisation with a fresh id", async () => {
    const state = await saveGradeAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, department: "dep-1" })
    );
    expect(state).toEqual({ status: "done", message: "Officer saved." });
    const [token, id, fields] = vi.mocked(saveGrade).mock.calls[0] ?? [];
    expect(token).toBe("tok-1");
    expect(id).toMatch(UUID);
    expect(fields).toMatchObject({
      code: "AO1",
      departmentId: "dep-1",
      rank: 2,
    });
  });

  it("refuses a department of another organisation, calling nothing", async () => {
    const state = await saveGradeAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, department: "dep-foreign" })
    );
    expect(state.status).toBe("error");
    expect(saveGrade).not.toHaveBeenCalled();
  });

  it("edits a grade of the organisation, keeping its own department", async () => {
    await saveGradeAction(
      "gaa",
      "grade-1",
      IDLE,
      form({ ...FIELDS, department: "dep-foreign" })
    );
    expect(saveGrade).toHaveBeenCalledWith(
      "tok-1",
      "grade-1",
      expect.objectContaining({ departmentId: "dep-1" })
    );
  });

  it("refuses a grade id that is not in the organisation's list", async () => {
    const state = await saveGradeAction(
      "gaa",
      "grade-foreign",
      IDLE,
      form(FIELDS)
    );
    expect(state.status).toBe("error");
    expect(saveGrade).not.toHaveBeenCalled();
  });

  it("refuses a foreign slug, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await saveGradeAction("other", "", IDLE, form(FIELDS));
    expect(state.status).toBe("error");
    expect(loadSetupDepartments).not.toHaveBeenCalled();
    expect(saveGrade).not.toHaveBeenCalled();
  });

  it("is forbidden when the API refuses the departments read", async () => {
    vi.mocked(loadSetupDepartments).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    const state = await saveGradeAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, department: "dep-1" })
    );
    expect(state.status).toBe("error");
    expect(saveGrade).not.toHaveBeenCalled();
  });

  it("shows the API's reason on a refused write and a plain sentence on failure", async () => {
    vi.mocked(saveGrade).mockResolvedValueOnce({
      ok: false,
      reason: "refused",
      message: "Grade code already exists in this department",
    });
    const input = form({ ...FIELDS, department: "dep-1" });
    expect(await saveGradeAction("gaa", "", IDLE, input)).toEqual({
      status: "error",
      message: "Grade code already exists in this department",
    });
    vi.mocked(saveGrade).mockResolvedValueOnce({
      ok: false,
      reason: "unavailable",
    });
    const failed = await saveGradeAction("gaa", "", IDLE, input);
    expect(failed.message).toContain("could not save this grade");
  });

  it("rejects a bad rank before any call", async () => {
    const state = await saveGradeAction(
      "gaa",
      "",
      IDLE,
      form({ ...FIELDS, rank: "0", department: "dep-1" })
    );
    expect(state.status).toBe("error");
    expect(saveGrade).not.toHaveBeenCalled();
  });

  it.each([
    [
      "0b0f3c52-6c1a-4c43-9a55-1d1f5a3c9f10",
      "/gaa/setup/grades/0b0f3c52-6c1a-4c43-9a55-1d1f5a3c9f10",
    ],
    ["GMS_SENIOR_TECH", "/gaa/setup/grades/GMS_SENIOR_TECH"],
    ["../../staff", "/gaa/setup/grades"],
    ["", "/gaa/setup/grades"],
  ])("leads back from a refused post of %j to %s", async (id, back) => {
    const data = form(FIELDS);
    data.set("page_account", "somebody-else");
    await expect(saveGradeAction("gaa", id, IDLE, data)).rejects.toThrow(
      `redirect /auth/not-done?${new URLSearchParams({ back })}`
    );
    expect(saveGrade).not.toHaveBeenCalled();
  });
});
