import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTrainingRecord } from "@/lib/hr-training";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { addTrainingRecordAction } from "./actions";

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
vi.mock("@/lib/hr-training", () => ({ createTrainingRecord: vi.fn() }));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const USER = "33333333-3333-4333-8333-333333333333";
const IDLE = { status: "idle" as const, message: "" };

function form(values: Record<string, string>) {
  const data = new FormData();
  data.set("page_account", "signed-in");
  const base = {
    course_name: "Fire safety",
    provider: "GAA Academy",
    completed_on: "2026-12-01",
    result: "completed",
    expires_on: "",
    notes: "",
  };
  for (const [key, value] of Object.entries({ ...base, ...values })) {
    data.set(key, value);
  }
  return data;
}

function run(values: Record<string, string> = {}) {
  return addTrainingRecordAction("gaa", USER, IDLE, form(values));
}

beforeEach(() => {
  vi.mocked(resolveOrganisationAccess)
    .mockReset()
    .mockResolvedValue({
      state: "granted",
      organisation: ORG,
      organisations: [ORG],
    });
  vi.mocked(createTrainingRecord).mockReset();
});

describe("addTrainingRecordAction", () => {
  it("posts the record for the checked organisation and the chosen person", async () => {
    vi.mocked(createTrainingRecord).mockResolvedValue({ ok: true });
    const state = await run({ notes: " bring ID " });

    expect(state).toEqual({
      status: "done",
      message: "Training record added.",
    });
    expect(createTrainingRecord).toHaveBeenCalledWith("tok-1", {
      organisation_id: "org-1",
      user_id: USER,
      course_name: "Fire safety",
      provider: "GAA Academy",
      completed_on: "2026-12-01",
      result: "completed",
      expires_on: null,
      notes: "bring ID",
    });
  });

  it("refuses a slug that is not granted without calling the API", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "no-access",
    } as never);
    const state = await run();

    expect(state.status).toBe("error");
    expect(createTrainingRecord).not.toHaveBeenCalled();
  });

  it.each([
    ["a bad date", { completed_on: "01/12/2026" }],
    ["an unknown result", { result: "passed" }],
    ["a blank course", { course_name: " " }],
    ["a bad expiry date", { expires_on: "soon" }],
    ["an expiry before the training date", { expires_on: "2026-11-01" }],
    [
      "an expiry on a result that is not completed",
      { result: "attended", expires_on: "2027-12-01" },
    ],
  ])("rejects %s before the API", async (_name, values) => {
    const state = await run(values);

    expect(state.status).toBe("error");
    expect(createTrainingRecord).not.toHaveBeenCalled();
  });

  it.each([400, 403, 404, 409])(
    "shows the API's sentence for a %i refusal",
    async () => {
      vi.mocked(createTrainingRecord).mockResolvedValue({
        ok: false,
        reason: "refused",
        message: "Outside your department",
      });
      expect(await run()).toEqual({
        status: "error",
        message: "Outside your department",
      });
    }
  );

  it("asks to check the details after a 422", async () => {
    vi.mocked(createTrainingRecord).mockResolvedValue({
      ok: false,
      reason: "invalid",
    });
    const state = await run();

    expect(state.status).toBe("error");
    expect(state.message).toContain("Check the training details");
  });

  it("says it could not save on an unexpected failure", async () => {
    vi.mocked(createTrainingRecord).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const state = await run();

    expect(state.status).toBe("error");
    expect(state.message).toContain("could not save");
  });
});
