import { beforeEach, describe, expect, it, vi } from "vitest";
import { loadSetupDepartments } from "@/lib/hr-setup";
import {
  loadUnionCoverage,
  saveUnionCoverage,
} from "@/lib/hr-setup-union-coverage";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { saveCoverageAction } from "./actions";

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
vi.mock("@/lib/hr-setup-union-coverage", () => ({
  loadUnionCoverage: vi.fn(),
  saveUnionCoverage: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const USER = "22222222-2222-4222-8222-222222222222";

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries(values)) {
    data.set(key, value);
  }
  return data;
}
const FIELDS = { user_id: USER, union_covered: "on", worker_type: "SHIFT" };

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
      departments: [{ id: "dep-1", name: "Fire" }] as never,
    });
  vi.mocked(loadUnionCoverage)
    .mockReset()
    .mockResolvedValue({ ok: true, profiles: [{ user_id: USER }] as never });
  vi.mocked(saveUnionCoverage).mockReset().mockResolvedValue({ ok: true });
});

describe("saveCoverageAction", () => {
  it("saves coverage for a person of the department", async () => {
    expect(
      await saveCoverageAction("gaa", "dep-1", IDLE, form(FIELDS))
    ).toEqual({ status: "done", message: "Union coverage saved." });
    expect(saveUnionCoverage).toHaveBeenCalledWith(
      "tok-1",
      USER,
      true,
      "SHIFT"
    );
  });

  it("an unticked box is not covered; a blank type is the default", async () => {
    await saveCoverageAction(
      "gaa",
      "dep-1",
      IDLE,
      form({ user_id: USER, worker_type: "" })
    );
    expect(saveUnionCoverage).toHaveBeenCalledWith("tok-1", USER, false, null);
  });

  it("refuses a foreign slug before any read", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const state = await saveCoverageAction(
      "other",
      "dep-1",
      IDLE,
      form(FIELDS)
    );
    expect(state.status).toBe("error");
    expect(loadSetupDepartments).not.toHaveBeenCalled();
    expect(loadUnionCoverage).not.toHaveBeenCalled();
    expect(saveUnionCoverage).not.toHaveBeenCalled();
  });

  it("refuses a department that is not the organisation's, reading no profiles", async () => {
    const state = await saveCoverageAction(
      "gaa",
      "dep-foreign",
      IDLE,
      form(FIELDS)
    );
    expect(state.message).toBe("This department is not in this organisation.");
    expect(loadUnionCoverage).not.toHaveBeenCalled();
    expect(saveUnionCoverage).not.toHaveBeenCalled();
  });

  it("refuses a person who is not in the department", async () => {
    const state = await saveCoverageAction(
      "gaa",
      "dep-1",
      IDLE,
      form({ ...FIELDS, user_id: "33333333-3333-4333-8333-333333333333" })
    );
    expect(state.message).toBe("This person is not in this department.");
    expect(saveUnionCoverage).not.toHaveBeenCalled();
  });

  it("refuses an unknown worker type before any read", async () => {
    const state = await saveCoverageAction(
      "gaa",
      "dep-1",
      IDLE,
      form({ ...FIELDS, worker_type: "BOSS" })
    );
    expect(state.message).toBe("Choose a worker type from the list.");
    expect(loadSetupDepartments).not.toHaveBeenCalled();
  });

  it("says no access when the API refuses the profile read", async () => {
    vi.mocked(loadUnionCoverage).mockResolvedValue({
      ok: false,
      reason: "not-admin",
    });
    const state = await saveCoverageAction("gaa", "dep-1", IDLE, form(FIELDS));
    expect(state.message).toBe(
      "You cannot change union coverage in this organisation."
    );
    expect(saveUnionCoverage).not.toHaveBeenCalled();
  });

  it("uses fixed wording, never the API's text", async () => {
    vi.mocked(saveUnionCoverage).mockResolvedValue({
      ok: false,
      reason: "refused",
    });
    expect(
      (await saveCoverageAction("gaa", "dep-1", IDLE, form(FIELDS))).message
    ).toBe("You cannot change union coverage for this person.");
    vi.mocked(saveUnionCoverage).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect(
      (await saveCoverageAction("gaa", "dep-1", IDLE, form(FIELDS))).message
    ).toBe("We could not save union coverage. Try again.");
  });
});
