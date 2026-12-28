import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadTrainingRequirements,
  removeTrainingRequirement,
  saveTrainingRequirement,
} from "@/lib/hr-training";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { removeRequirementAction, saveRequirementAction } from "./actions";

vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({
    accessToken: "tok-1",
    userId: "signed-in",
  })),
}));
vi.mock("@/lib/organisation-access", () => ({
  resolveOrganisationAccess: vi.fn(),
}));
vi.mock("@/lib/hr-training", () => ({
  loadTrainingRequirements: vi.fn(),
  removeTrainingRequirement: vi.fn(),
  saveTrainingRequirement: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const ID = "33333333-3333-4333-8333-333333333333";
const IDLE = { status: "idle" as const, message: "" };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  for (const [key, value] of Object.entries({
    course_name: "Fire safety",
    position: "",
    valid_months: "",
    ...values,
  })) {
    data.set(key, value);
  }
  return data;
}

const sendSaveRequirement = (
  org: string,
  id: string | null,
  previous: Parameters<typeof saveRequirementAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("department_id", id ?? "");
  return saveRequirementAction(previous, data);
};

const sendRemoveRequirement = (
  org: string,
  id: string | null,
  previous: Parameters<typeof removeRequirementAction>[0],
  data = new FormData()
) => {
  data.set("page_account", "signed-in");
  data.set("org_slug", org);
  data.set("requirement_id", id ?? "");
  return removeRequirementAction(previous, data);
};

function listed(...ids: string[]) {
  vi.mocked(loadTrainingRequirements).mockResolvedValue({
    ok: true,
    value: { data: ids.map((id) => ({ id })) } as never,
  });
}

beforeEach(() => {
  listed(ID);
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(saveTrainingRequirement)
    .mockReset()
    .mockResolvedValue({ ok: true, value: null });
  vi.mocked(removeTrainingRequirement)
    .mockReset()
    .mockResolvedValue({ ok: true, value: null });
});

describe("required training actions", () => {
  it("sends the checked organisation and leaves empty fields out", async () => {
    const state = await sendSaveRequirement("gaa", "ops", IDLE, form({}));
    expect(state.status).toBe("done");
    expect(saveTrainingRequirement).toHaveBeenCalledWith("tok-1", {
      course_name: "Fire safety",
      department_id: "ops",
      organisation_id: "org-1",
      position: null,
      valid_months: null,
    });
  });

  it.each<Record<string, string>>([
    { course_name: "" },
    { valid_months: "0" },
    { valid_months: "1.5" },
    { valid_months: "121" },
  ])("refuses %o before the API is asked", async (values) => {
    const state = await sendSaveRequirement("gaa", "ops", IDLE, form(values));
    expect(state.status).toBe("error");
    expect(saveTrainingRequirement).not.toHaveBeenCalled();
  });

  it("shows the API's own refusal", async () => {
    vi.mocked(removeTrainingRequirement).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Training requirement not found",
    });
    expect(await sendRemoveRequirement("gaa", ID, IDLE)).toEqual({
      status: "error",
      message: "Training requirement not found",
    });
  });

  it("ends only a requirement of this organisation", async () => {
    expect((await sendRemoveRequirement("gaa", ID, IDLE)).status).toBe("done");
    expect(loadTrainingRequirements).toHaveBeenLastCalledWith("tok-1", "org-1");
    vi.mocked(removeTrainingRequirement).mockClear();
    listed();
    const foreign = await sendRemoveRequirement("gaa", ID, IDLE);
    expect(foreign.message).toContain("could not find");
    vi.mocked(loadTrainingRequirements).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const unchecked = await sendRemoveRequirement("gaa", ID, IDLE);
    expect(unchecked.message).toContain("Try again");
    expect(removeTrainingRequirement).not.toHaveBeenCalled();
  });

  it("does nothing outside the person's organisations", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    });
    const saved = await sendSaveRequirement("other", "ops", IDLE, form({}));
    const removed = await sendRemoveRequirement("other", ID, IDLE);
    expect([saved.status, removed.status]).toEqual(["error", "error"]);
    expect(saveTrainingRequirement).not.toHaveBeenCalled();
    expect(removeTrainingRequirement).not.toHaveBeenCalled();
  });
});
