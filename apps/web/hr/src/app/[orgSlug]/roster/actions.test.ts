import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import { moveRosterPeriod, saveRosterAssignments } from "@/lib/hr-roster-edit";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { movePeriodAction, saveAssignmentsAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1" })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-roster", () => ({
  loadRosterDepartments: vi.fn(),
  loadRosterPeriods: vi.fn(),
}));
vi.mock("@/lib/hr-roster-edit", () => ({
  moveRosterPeriod: vi.fn(),
  saveRosterAssignments: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const SCOPE = { departmentId: "dep-1", orgSlug: "gaa", periodId: "p-1" };
const PERIOD = {
  id: "p-1",
  department_id: "dep-1",
  period_start: "2026-12-01",
  period_end: "2026-12-14",
  status: "DRAFT",
  allowed_actions: ["edit", "publish"],
};

function form(values: Record<string, string | string[]>) {
  const data = new FormData();
  for (const [key, value] of Object.entries(values)) {
    for (const item of Array.isArray(value) ? value : [value]) {
      data.append(key, item);
    }
  }
  return data;
}

const GOOD = form({
  people: ["user-a", "user-b"],
  from: "2026-12-02",
  to: "2026-12-03",
  shift: "D",
});

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(loadRosterDepartments)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: [
        { id: "dep-1", organisation_id: "org-1", code: "O", name: "Ops" },
      ],
    });
  vi.mocked(loadRosterPeriods)
    .mockReset()
    .mockResolvedValue({ ok: true, value: [PERIOD as never] });
  vi.mocked(saveRosterAssignments).mockReset().mockResolvedValue({ ok: true });
  vi.mocked(moveRosterPeriod).mockReset().mockResolvedValue({ ok: true });
});

describe("saveAssignmentsAction", () => {
  it("expands the people and days and sends them with the re-read period id", async () => {
    const state = await saveAssignmentsAction(SCOPE, IDLE, GOOD);
    expect(state.status).toBe("done");
    expect(saveRosterAssignments).toHaveBeenCalledWith("tok-1", {
      dates: ["2026-12-02", "2026-12-03"],
      overrideReason: "",
      periodId: "p-1",
      shiftCode: "D",
      userIds: ["user-a", "user-b"],
    });
  });

  it("refuses a department outside the person's own list before any write", async () => {
    const state = await saveAssignmentsAction(
      { ...SCOPE, departmentId: "dep-9" },
      IDLE,
      GOOD
    );
    expect(state.status).toBe("error");
    expect(saveRosterAssignments).not.toHaveBeenCalled();
  });

  it("refuses a foreign organisation slug", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    expect((await saveAssignmentsAction(SCOPE, IDLE, GOOD)).status).toBe(
      "error"
    );
    expect(saveRosterAssignments).not.toHaveBeenCalled();
  });

  it("refuses a period that cannot be edited (closed)", async () => {
    vi.mocked(loadRosterPeriods).mockResolvedValue({
      ok: true,
      value: [{ ...PERIOD, allowed_actions: [] } as never],
    });
    expect((await saveAssignmentsAction(SCOPE, IDLE, GOOD)).status).toBe(
      "error"
    );
    expect(saveRosterAssignments).not.toHaveBeenCalled();
  });

  it.each([
    ["no people", form({ from: "2026-12-02", shift: "D" })],
    [
      "days outside the period",
      form({ people: "u", from: "2026-11-30", shift: "D" }),
    ],
    [
      "last day before first",
      form({ people: "u", from: "2026-12-05", to: "2026-12-04", shift: "D" }),
    ],
    ["no shift", form({ people: "u", from: "2026-12-02" })],
  ])("refuses %s without a request", async (_name, data) => {
    expect((await saveAssignmentsAction(SCOPE, IDLE, data)).status).toBe(
      "error"
    );
    expect(saveRosterAssignments).not.toHaveBeenCalled();
  });

  it("turns roster rule warnings into a request for a reason", async () => {
    vi.mocked(saveRosterAssignments).mockResolvedValue({
      ok: false,
      reason: "needs-reason",
      message: "1 roster rule warning: give a reason to save anyway",
    });
    expect(await saveAssignmentsAction(SCOPE, IDLE, GOOD)).toEqual({
      status: "needs-reason",
      message: "1 roster rule warning: give a reason to save anyway",
    });
  });

  it("says unavailable on a server failure", async () => {
    vi.mocked(saveRosterAssignments).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await saveAssignmentsAction(SCOPE, IDLE, GOOD);
    expect(state.status).toBe("error");
    expect(state.message).toContain("could not save");
  });
});

describe("movePeriodAction", () => {
  it("publishes a draft", async () => {
    const state = await movePeriodAction(
      { ...SCOPE, move: "publish" },
      IDLE,
      form({})
    );
    expect(state.status).toBe("done");
    expect(moveRosterPeriod).toHaveBeenCalledWith(
      "tok-1",
      "publish",
      "p-1",
      ""
    );
  });

  it("shows the API's refusal when the person lacks the publish key", async () => {
    vi.mocked(moveRosterPeriod).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Permission denied",
    });
    expect(
      await movePeriodAction({ ...SCOPE, move: "publish" }, IDLE, form({}))
    ).toEqual({ status: "error", message: "Permission denied" });
  });

  it("does not close a period whose status does not allow it", async () => {
    const state = await movePeriodAction(
      { ...SCOPE, move: "close" },
      IDLE,
      form({})
    );
    expect(state.status).toBe("error");
    expect(moveRosterPeriod).not.toHaveBeenCalled();
  });
});
