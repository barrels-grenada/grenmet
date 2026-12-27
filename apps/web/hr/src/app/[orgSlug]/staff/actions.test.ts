import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadOrganisationGrades } from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { addStaffAction } from "./actions";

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
vi.mock("@/lib/hr-staff-add", () => ({ addStaffMember: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const GRADES = [
  {
    id: "grade-1",
    department_id: "dep-1",
    code: "A",
    label: "Officer",
    rank: 1,
    is_active: true,
  },
  {
    id: "grade-2",
    department_id: "dep-2",
    code: "B",
    label: "Closed",
    rank: 2,
    is_active: false,
  },
];
const IDLE = { status: "idle" as const, message: "" };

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
  vi.mocked(loadOrganisationGrades)
    .mockReset()
    .mockResolvedValue({ ok: true, grades: GRADES });
  vi.mocked(addStaffMember).mockReset();
});

describe("addStaffAction", () => {
  it("adds the person in the grade's department and the checked organisation", async () => {
    vi.mocked(addStaffMember).mockResolvedValue({
      ok: true,
      result: { message: "Staff member added." } as never,
    });
    const state = await addStaffAction(
      "gaa",
      IDLE,
      form({ email: " a@example.com ", grade: "grade-1", first_name: "A" })
    );

    expect(state).toEqual({ status: "done", message: "Staff member added." });
    expect(addStaffMember).toHaveBeenCalledWith("tok-1", {
      departmentId: "dep-1",
      email: "a@example.com",
      firstName: "A",
      gradeId: "grade-1",
      lastName: "",
      organisationId: "org-1",
    });
  });

  it("refuses an organisation that is not the person's own, calling nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await addStaffAction(
      "other",
      IDLE,
      form({ email: "a@example.com", grade: "grade-1" })
    );
    expect(state.status).toBe("error");
    expect(addStaffMember).not.toHaveBeenCalled();
  });

  it("asks for the missing email or grade", async () => {
    const state = await addStaffAction("gaa", IDLE, form({ email: "" }));
    expect(state.status).toBe("error");
    expect(addStaffMember).not.toHaveBeenCalled();
  });

  it("refuses a grade that is inactive or not in the organisation", async () => {
    for (const grade of ["grade-2", "grade-x"]) {
      const state = await addStaffAction(
        "gaa",
        IDLE,
        form({ email: "a@example.com", grade })
      );
      expect(state).toEqual({
        status: "error",
        message: "Choose a department and grade.",
      });
    }
    expect(addStaffMember).not.toHaveBeenCalled();
  });

  it("shows the API's reason when it refuses", async () => {
    vi.mocked(addStaffMember).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Permission denied",
    });
    expect(
      await addStaffAction(
        "gaa",
        IDLE,
        form({ email: "a@example.com", grade: "grade-1" })
      )
    ).toEqual({ status: "error", message: "Permission denied" });
  });

  it("says it could not add when the API is down", async () => {
    vi.mocked(addStaffMember).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await addStaffAction(
      "gaa",
      IDLE,
      form({ email: "a@example.com", grade: "grade-1" })
    );
    expect(state.status).toBe("error");
    expect(state.message).toContain("could not add");
  });
});
