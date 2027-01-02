import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadOrganisationGrades, loadStaffRecord } from "@/lib/hr-staff";
import {
  changeEmploymentStatus,
  correctEmployment,
  moveStaff,
  readPosition,
} from "@/lib/hr-staff-edit";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import {
  changeStatusAction,
  correctEmploymentAction,
  moveStaffAction,
} from "./actions";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "test" }),
}));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  getSession: vi.fn(async () => ({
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
  correctEmployment: vi.fn(),
  readPosition: vi.fn(),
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

function form(values: Record<string, string>, org: string, person: string) {
  const data = new FormData();
  data.set("org_slug", org);
  data.set("user_id", person);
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
      await changeStatusAction(IDLE, form({ status: "INACTIVE" }, "gaa", "u-1"))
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
      IDLE,
      form({ status: "INACTIVE" }, "other", "u-1")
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
      IDLE,
      form({ status: "INACTIVE" }, "gaa", "u-9")
    );
    expect(state.status).toBe("error");
    expect(changeEmploymentStatus).not.toHaveBeenCalled();
  });

  it.each(["", "BANNED", "active"])(
    "refuses the status %j before calling the API",
    async (status) => {
      const state = await changeStatusAction(
        IDLE,
        form({ status }, "gaa", "u-1")
      );
      expect(state.status).toBe("error");
      expect(changeEmploymentStatus).not.toHaveBeenCalled();
    }
  );

  it("does nothing when the status is the current one", async () => {
    const state = await changeStatusAction(
      IDLE,
      form({ status: "ACTIVE" }, "gaa", "u-1")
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
      IDLE,
      form({ status: "TERMINATED" }, "gaa", "u-1")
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
      await changeStatusAction(IDLE, form({ status: "INACTIVE" }, "gaa", "u-1"))
    ).toEqual({
      status: "error",
      message: "You cannot change your own employment status",
    });
  });
});

describe("moveStaffAction", () => {
  it("moves to the chosen grade, taking the department from the grade", async () => {
    expect(
      await moveStaffAction(IDLE, form({ grade: "g-2" }, "gaa", "u-1"))
    ).toEqual({ status: "done", message: "Saved." });
    expect(moveStaff).toHaveBeenCalledWith("tok-1", "org-1", RECORD, {
      departmentId: "ops",
      gradeId: "g-2",
    });
  });

  it.each(["", "g-3", "g-unknown"])(
    "refuses grade %j (blank, retired or not in this organisation)",
    async (grade) => {
      const state = await moveStaffAction(IDLE, form({ grade }, "gaa", "u-1"));
      expect(state.status).toBe("error");
      expect(moveStaff).not.toHaveBeenCalled();
    }
  );

  it("does nothing when the grade is the current one", async () => {
    const state = await moveStaffAction(
      IDLE,
      form({ grade: "g-1" }, "gaa", "u-1")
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
      IDLE,
      form({ grade: "g-2" }, "gaa", "u-9")
    );
    expect(state.status).toBe("error");
    expect(moveStaff).not.toHaveBeenCalled();
  });

  it("asks for two-step verification when the API wants a step-up", async () => {
    vi.mocked(moveStaff).mockResolvedValue({ ok: false, reason: "step-up" });
    expect(
      (await moveStaffAction(IDLE, form({ grade: "g-2" }, "gaa", "u-1")))
        .message
    ).toContain("two-step verification");
  });
});

describe("employment corrections", () => {
  function submit(values: Record<string, string>) {
    return correctEmploymentAction(
      IDLE,
      form({ previous: "", ...values }, "gaa", "u-1")
    );
  }
  beforeEach(() => {
    vi.mocked(correctEmployment).mockReset().mockResolvedValue(OK);
    vi.mocked(readPosition).mockReset().mockResolvedValue("Officer");
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: {
        user_id: "u-1",
        start_date: "2025-01-01",
        grade_id: "",
      } as never,
    });
  });
  it("uses Grenada midnight and requires confirmation through today", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-03-02T03:00:00Z"));
      for (const day of ["2026-02-28", "2026-03-01"]) {
        expect(await submit({ day })).toMatchObject({
          status: "error",
          typed: day,
          message: expect.stringContaining("Confirm"),
        });
      }
      expect(correctEmployment).not.toHaveBeenCalled();
      for (const day of ["2026-02-28", "2026-03-01", "2026-03-02"]) {
        expect(
          (await submit({ day, confirm: day === "2026-03-02" ? "" : "yes" }))
            .status
        ).toBe("done");
        expect(correctEmployment).toHaveBeenLastCalledWith("tok-1", "u-1", {
          end_date: day,
        });
      }
    } finally {
      vi.useRealTimers();
    }
  });
  it.each(["", "2026-02-30", "2024-12-31"])(
    "refuses %s even when confirmed",
    async (day) => {
      expect((await submit({ day, confirm: "yes" })).status).toBe("error");
      expect(correctEmployment).not.toHaveBeenCalled();
    }
  );
  it("shows a changed date before allowing an explicit clear", async () => {
    const previous = "2030-01-03";
    vi.mocked(loadStaffRecord).mockResolvedValue({
      ok: true,
      record: { user_id: "u-1", end_date: previous } as never,
    });
    expect((await submit({ clear: "yes" })).message).toContain(
      "3 January 2030"
    );
    expect(correctEmployment).not.toHaveBeenCalled();
    await submit({ previous, clear: "yes" });
    expect(correctEmployment).toHaveBeenCalledWith("tok-1", "u-1", {
      end_date: null,
    });
  });
  it("asks before a far day, and before a passed day is cleared or moved", async () => {
    const record = (end_date: string | null, employment_status = "ACTIVE") =>
      vi.mocked(loadStaffRecord).mockResolvedValue({
        ok: true,
        record: { user_id: "u-1", end_date, employment_status } as never,
      });
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date("2026-03-02T12:00:00Z"));
      record(null);
      expect((await submit({ day: "2027-03-03" })).message).toContain("year");
      expect((await submit({ day: "2027-03-02" })).status).toBe("done");
      const previous = "2026-03-01";
      record(previous);
      const changes: Record<string, string>[] = [
        { clear: "yes" },
        { day: "2026-04-01" },
      ];
      for (const change of changes) {
        expect((await submit({ previous, ...change })).message).toContain(
          "work again at once"
        );
        expect(
          (await submit({ previous, ...change, confirm: "yes" })).status
        ).toBe("done");
      }
      // Ended for good: clearing gives nothing back.
      record(previous, "TERMINATED");
      expect((await submit({ previous, clear: "yes" })).status).toBe("done");
      expect(correctEmployment).toHaveBeenCalledTimes(4);
    } finally {
      vi.useRealTimers();
    }
  });
  it("refuses an account switch before reading", async () => {
    expect(
      (await submit({ page_account: "other", day: "2030-01-01" })).status
    ).toBe("error");
    expect(loadStaffRecord).not.toHaveBeenCalled();
  });
  it("checks the current position, length and grade before editing", async () => {
    const position = "Clerk";
    const previous = "Officer";
    expect(await submit({ position })).toMatchObject({
      typed: position,
      message: expect.stringContaining(previous),
    });
    await submit({ position: "a".repeat(151), previous });
    vi.mocked(loadStaffRecord).mockResolvedValueOnce({
      ok: true,
      record: RECORD,
    });
    await submit({ position, previous });
    expect(correctEmployment).not.toHaveBeenCalled();
    await submit({ position, previous });
    expect(correctEmployment).toHaveBeenCalledWith("tok-1", "u-1", {
      position,
    });
  });
  it.each([
    [
      "Changing an end date on someone who holds organisation-wide roles needs organisation-wide HR employment authority",
      "organisation-wide roles",
    ],
    ["Supervisors can update only users in their department", "permission"],
  ])("explains %s and keeps the entry", async (message, words) => {
    vi.mocked(correctEmployment).mockResolvedValue({
      ok: false,
      reason: "refused",
      message,
    });
    const day = "2030-01-03";
    expect(await submit({ day, confirm: "yes" })).toMatchObject({
      status: "error",
      message: expect.stringContaining(words),
      typed: day,
    });
  });
});
