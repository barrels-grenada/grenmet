import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import { changeEmploymentStatus, moveStaff } from "@/lib/hr-staff-edit";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { changeStatusAction, moveStaffAction } from "./actions";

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
vi.mock("@/lib/hr-staff", () => ({
  loadOrganisationGrades: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("@/lib/hr-staff-edit", () => ({
  changeEmploymentStatus: vi.fn(),
  moveStaff: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const RECORD = {
  user_id: "u-1",
  department_id: "ops",
  grade_id: "g-1",
  employment_status: "ACTIVE",
} as never;
const GRADES = [
  { id: "g-1", department_id: "ops", label: "One", is_active: true },
  { id: "g-2", department_id: "ops", label: "Two", is_active: true },
  { id: "g-3", department_id: "fin", label: "Three", is_active: false },
] as never;
const OK = { ok: true as const, value: { message: "Saved." } };

function form(values: Record<string, string>) {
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
  vi.mocked(loadStaffRecord)
    .mockReset()
    .mockResolvedValue({ ok: true, record: RECORD });
  vi.mocked(loadOrganisationGrades)
    .mockReset()
    .mockResolvedValue({ ok: true, grades: GRADES });
  vi.mocked(changeEmploymentStatus).mockReset().mockResolvedValue(OK);
  vi.mocked(moveStaff).mockReset().mockResolvedValue(OK);
});

describe("changeStatusAction", () => {
  it("changes the status of the record read from the checked organisation", async () => {
    expect(
      await changeStatusAction("gaa", "u-1", IDLE, form({ status: "INACTIVE" }))
    ).toEqual({ status: "done", message: "Saved." });
    expect(loadStaffRecord).toHaveBeenCalledWith("tok-1", "org-1", "u-1");
    expect(changeEmploymentStatus).toHaveBeenCalledWith(
      "tok-1",
      "u-1",
      "INACTIVE"
    );
  });

  it("writes nothing when the slug is not the person's own", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await changeStatusAction(
      "other",
      "u-1",
      IDLE,
      form({ status: "INACTIVE" })
    );
    expect(state.status).toBe("error");
    expect(changeEmploymentStatus).not.toHaveBeenCalled();
  });

  it("writes nothing for a person outside the organisation", async () => {
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    const state = await changeStatusAction(
      "gaa",
      "u-9",
      IDLE,
      form({ status: "INACTIVE" })
    );
    expect(state.status).toBe("error");
    expect(changeEmploymentStatus).not.toHaveBeenCalled();
  });

  it.each(["", "BANNED", "active"])(
    "refuses the status %j before calling the API",
    async (status) => {
      const state = await changeStatusAction(
        "gaa",
        "u-1",
        IDLE,
        form({ status })
      );
      expect(state.status).toBe("error");
      expect(changeEmploymentStatus).not.toHaveBeenCalled();
    }
  );

  it("does nothing when the status is the current one", async () => {
    const state = await changeStatusAction(
      "gaa",
      "u-1",
      IDLE,
      form({ status: "ACTIVE" })
    );
    expect(state.status).toBe("error");
    expect(changeEmploymentStatus).not.toHaveBeenCalled();
  });

  it("asks for two-step verification when the API wants a step-up", async () => {
    vi.mocked(changeEmploymentStatus).mockResolvedValue({
      ok: false,
      reason: "step-up",
    });
    const state = await changeStatusAction(
      "gaa",
      "u-1",
      IDLE,
      form({ status: "TERMINATED" })
    );
    expect(state).toEqual({
      status: "error",
      message:
        "Confirm your sign-in with two-step verification, then try again.",
    });
  });

  it("shows the API's own sentence for a refusal", async () => {
    vi.mocked(changeEmploymentStatus).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "You cannot change your own employment status",
    });
    expect(
      await changeStatusAction("gaa", "u-1", IDLE, form({ status: "INACTIVE" }))
    ).toEqual({
      status: "error",
      message: "You cannot change your own employment status",
    });
  });
});

describe("moveStaffAction", () => {
  it("moves to the chosen grade, taking the department from the grade", async () => {
    expect(
      await moveStaffAction("gaa", "u-1", IDLE, form({ grade: "g-2" }))
    ).toEqual({ status: "done", message: "Saved." });
    expect(moveStaff).toHaveBeenCalledWith("tok-1", "org-1", RECORD, {
      departmentId: "ops",
      gradeId: "g-2",
    });
  });

  it.each(["", "g-3", "g-unknown"])(
    "refuses grade %j (blank, retired or not in this organisation)",
    async (grade) => {
      const state = await moveStaffAction("gaa", "u-1", IDLE, form({ grade }));
      expect(state.status).toBe("error");
      expect(moveStaff).not.toHaveBeenCalled();
    }
  );

  it("does nothing when the grade is the current one", async () => {
    const state = await moveStaffAction(
      "gaa",
      "u-1",
      IDLE,
      form({ grade: "g-1" })
    );
    expect(state.status).toBe("error");
    expect(moveStaff).not.toHaveBeenCalled();
  });

  it("writes nothing for a person outside the organisation", async () => {
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: false,
      reason: "not-found",
    });
    const state = await moveStaffAction(
      "gaa",
      "u-9",
      IDLE,
      form({ grade: "g-2" })
    );
    expect(state.status).toBe("error");
    expect(moveStaff).not.toHaveBeenCalled();
  });

  it("asks for two-step verification when the API wants a step-up", async () => {
    vi.mocked(moveStaff).mockResolvedValue({ ok: false, reason: "step-up" });
    expect(
      (await moveStaffAction("gaa", "u-1", IDLE, form({ grade: "g-2" })))
        .message
    ).toContain("two-step verification");
  });
});
