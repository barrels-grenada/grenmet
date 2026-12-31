import { beforeEach, expect, it, vi } from "vitest";
import {
  loadOrganisationGrades,
  loadOrganisationStaff,
  loadStaffRecord,
} from "@/lib/hr-staff";
import { addStaffMember } from "@/lib/hr-staff-add";
import { endStaffAccess, saveSupervisor } from "@/lib/hr-staff-manage";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import {
  approveStaffAction,
  endAccessAction,
  saveSupervisorAction,
} from "./actions";

vi.mock("next/headers", () => ({
  headers: async () => new Headers({ "next-action": "a" }),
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
  loadOrganisationStaff: vi.fn(),
  loadStaffRecord: vi.fn(),
}));
vi.mock("@/lib/hr-staff-add", () => ({ addStaffMember: vi.fn() }));
vi.mock("@/lib/hr-staff-manage", () => ({
  endStaffAccess: vi.fn(),
  saveSupervisor: vi.fn(),
}));

const ORG = { id: "org-1", name: "GAA", scope: "ALL" as const, slug: "gaa" };
const RECORD = {
  department_id: "ops",
  email: "ada@example.com",
  grade_id: "g-1",
  registration_pending: true,
  status: "active",
  user_id: "u-1",
  version: "v7",
};
const SAVED = { ok: true as const, value: { message: "Saved." } };
const CONSOLE = /Barrels admin console/u;
const CHANGED = /changed since the page was opened/u;
const TICK = /Tick the box/u;
const WRITES = [addStaffMember, saveSupervisor, endStaffAccess];

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) data.set(key, value);
  return data;
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.mocked(resolveOrganisationAccess).mockResolvedValue({
    organisation: ORG,
    organisations: [ORG],
    state: "granted",
  });
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: RECORD as never,
  });
  vi.mocked(loadOrganisationGrades).mockResolvedValue({
    grades: [
      { department_id: "ops", id: "g-1", is_active: true },
      { department_id: "fin", id: "g-2", is_active: true },
      { department_id: "ops", id: "g-old", is_active: false },
    ] as never,
    ok: true,
  });
  vi.mocked(loadOrganisationStaff).mockResolvedValue({
    ok: true,
    staff: [
      {
        account_active: true,
        employment_status: "ACTIVE",
        department_id: "ops",
        employment_ready: true,
        name: "Boss",
        status: "active",
        user_id: "boss",
      },
      { department_id: "fin", name: "Far", user_id: "far" },
    ] as never,
  });
  vi.mocked(addStaffMember).mockResolvedValue({
    ok: true,
    result: { message: "Approved." } as never,
  });
  vi.mocked(saveSupervisor).mockResolvedValue(SAVED);
  vi.mocked(endStaffAccess).mockResolvedValue(SAVED);
});

it("approves the person of the page, in the job that was chosen", async () => {
  const state = await approveStaffAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ grade: "g-2", version: "v7" })
  );
  expect(state).toEqual({ message: "Approved.", status: "done" });
  expect(addStaffMember).toHaveBeenCalledWith(
    "tok-1",
    expect.objectContaining({
      departmentId: "fin",
      email: "ada@example.com",
      expectedUserId: "u-1",
      expectedVersion: "v7",
      gradeId: "g-2",
      organisationId: "org-1",
    })
  );
});

it("approves nobody twice, and in no retired or foreign grade", async () => {
  for (const grade of ["", "g-old", "foreign"]) {
    const state = await approveStaffAction(
      "gaa",
      "u-1",
      SETUP_FORM_IDLE,
      form({ grade, version: "v7" })
    );
    expect(state.status).toBe("error");
  }
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: true,
    record: { ...RECORD, registration_pending: false } as never,
  });
  const again = await approveStaffAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ grade: "g-1", version: "v7" })
  );
  expect(again.status).toBe("error");
  expect(addStaffMember).not.toHaveBeenCalled();
});

it("saves a supervisor from the list, or none, with the version of the page", async () => {
  await saveSupervisorAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ mailbox: "on", supervisor: "boss", version: "v7" })
  );
  expect(saveSupervisor).toHaveBeenLastCalledWith("tok-1", "org-1", RECORD, {
    mailboxReady: true,
    supervisorId: "boss",
    version: "v7",
  });
  await saveSupervisorAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ version: "v7" })
  );
  expect(saveSupervisor).toHaveBeenLastCalledWith("tok-1", "org-1", RECORD, {
    mailboxReady: false,
    supervisorId: "",
    version: "v7",
  });
  const far = await saveSupervisorAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ supervisor: "far", version: "v7" })
  );
  expect(far.status).toBe("error");
  expect(saveSupervisor).toHaveBeenCalledTimes(2);
});

it("changes nothing from a page that is older than the record, or that names no version", async () => {
  for (const version of ["v6", ""]) {
    for (const action of [approveStaffAction, saveSupervisorAction]) {
      const state = await action(
        "gaa",
        "u-1",
        SETUP_FORM_IDLE,
        form({ grade: "g-1", supervisor: "boss", version })
      );
      expect(state.message).toMatch(CHANGED);
    }
  }
  for (const write of WRITES) expect(write).not.toHaveBeenCalled();
});

it("ends access only after the box is ticked", async () => {
  const unticked = await endAccessAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({})
  );
  expect(unticked.message).toMatch(TICK);
  expect(endStaffAccess).not.toHaveBeenCalled();
  await endAccessAction("gaa", "u-1", SETUP_FORM_IDLE, form({ sure: "on" }));
  expect(endStaffAccess).toHaveBeenCalledWith("tok-1", "u-1");
});

it("says where a role of the admin console is ended", async () => {
  vi.mocked(endStaffAccess).mockResolvedValue({ ok: false, reason: "step-up" });
  const state = await endAccessAction(
    "gaa",
    "u-1",
    SETUP_FORM_IDLE,
    form({ sure: "on" })
  );
  expect(state.message).toMatch(CONSOLE);
});

it("writes nothing for a foreign organisation, a foreign person or another account", async () => {
  const good = () =>
    form({ grade: "g-1", supervisor: "boss", sure: "on", version: "v7" });
  const all = async (data: () => FormData) => {
    for (const action of [
      approveStaffAction,
      saveSupervisorAction,
      endAccessAction,
    ]) {
      // One after another, as a person would.
      const state = await action("gaa", "u-1", SETUP_FORM_IDLE, data());
      expect(state.status).toBe("error");
    }
  };
  await all(() => {
    const data = good();
    data.set("page_account", "somebody-else");
    return data;
  });
  expect(loadStaffRecord).not.toHaveBeenCalled();
  vi.mocked(loadStaffRecord).mockResolvedValue({
    ok: false,
    reason: "not-found",
  });
  await all(good);
  vi.mocked(resolveOrganisationAccess).mockResolvedValue({
    organisations: [ORG],
    state: "not-granted",
  });
  await all(good);
  for (const write of WRITES) expect(write).not.toHaveBeenCalled();
});
