import { beforeEach, describe, expect, it, vi } from "vitest";
import { decide, loadApprovals } from "@/lib/hr-approvals";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { decideRequestAction } from "./actions";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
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
vi.mock("@/lib/hr-approvals", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-approvals")>()),
  decide: vi.fn(),
  loadApprovals: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const INSTANCE = "33333333-3333-4333-8333-333333333333";
const STEP = "44444444-4444-4444-8444-444444444444";
const SAVED = { ok: true as const, value: { rules: [] } };
const NO_LONGER = /no longer waiting/u;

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
  vi.mocked(loadApprovals)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      value: [{ instance_id: INSTANCE, step_id: STEP } as never],
    });
  vi.mocked(decide).mockReset().mockResolvedValue(SAVED);
});

describe("decideRequestAction", () => {
  it("refuses a request that was changed and sent again since the page", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: true,
      value: [
        {
          instance_id: INSTANCE,
          step_id: STEP,
          submitted_at: "2026-12-30T14:00:00Z",
        } as never,
      ],
    });
    const decision = { decision: "APPROVE", instance_id: INSTANCE };
    for (const sent_at of ["2026-12-30T09:00:00Z", ""]) {
      const state = await decideRequestAction(
        "gaa",
        IDLE,
        form({ ...decision, sent_at })
      );
      expect(state.message).toContain("changed and sent again");
    }
    expect(decide).not.toHaveBeenCalled();
    await expect(
      decideRequestAction(
        "gaa",
        IDLE,
        form({ ...decision, sent_at: "2026-12-30T14:00:00Z" })
      )
    ).rejects.toThrow("done=approved");
  });

  it("approves with the step read from the inbox, not the form", async () => {
    await expect(
      decideRequestAction(
        "gaa",
        IDLE,
        form({ decision: "APPROVE", instance_id: INSTANCE })
      )
    ).rejects.toThrow("redirect:/gaa/approvals?done=approved");
    expect(loadApprovals).toHaveBeenCalledWith("tok-1", "org-1");
    expect(decide).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ step_id: STEP }),
      { action: "APPROVE", note: "", ruleReason: "" }
    );
  });

  it("keeps the roster rules, and so the typed reason, when an approval fails", async () => {
    const broken = { ...IDLE, rules: ["Rest is too short"] };
    const approve = (rule_reason: string) =>
      decideRequestAction(
        "gaa",
        broken,
        form({ decision: "APPROVE", instance_id: INSTANCE, rule_reason })
      );
    vi.mocked(decide).mockResolvedValue({ ok: false, reason: "unavailable" });
    expect((await approve("Nobody else is free")).rules).toEqual(broken.rules);
    expect((await approve("no")).rules).toEqual(broken.rules);
    expect((await approve("a".repeat(5000))).rules).toEqual(broken.rules);
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    expect((await approve("Nobody else is free")).rules).toEqual(broken.rules);
    const returned = await decideRequestAction(
      "gaa",
      broken,
      form({ decision: "RETURN", instance_id: INSTANCE })
    );
    expect(returned.rules).toBeUndefined();
  });

  it("declines as a rejection", async () => {
    await expect(
      decideRequestAction(
        "gaa",
        IDLE,
        form({ decision: "REJECT", instance_id: INSTANCE })
      )
    ).rejects.toThrow("redirect:/gaa/approvals?done=declined");
    expect(decide).toHaveBeenCalledWith("tok-1", expect.anything(), {
      action: "REJECT",
      note: "",
      ruleReason: "",
    });
  });

  it("refuses a request that is not in this organisation's own list", async () => {
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: "someone-elses" })
    );
    expect(result.status).toBe("error");
    expect(result.message).toMatch(NO_LONGER);
    expect(decide).not.toHaveBeenCalled();
  });

  it("refuses to decline a recording step", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: true,
      value: [
        { instance_id: INSTANCE, step_id: STEP, purpose: "RECORDING" } as never,
      ],
    });
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "REJECT", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(decide).not.toHaveBeenCalled();
  });

  it("refuses an organisation outside the person's list", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    } as never);
    const result = await decideRequestAction(
      "other",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(loadApprovals).not.toHaveBeenCalled();
    expect(decide).not.toHaveBeenCalled();
  });

  it("refuses an unknown decision before any read", async () => {
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "CANCEL", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(decide).not.toHaveBeenCalled();
  });

  it("shows the API's refusal in its own words", async () => {
    vi.mocked(decide).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Not allowed to perform this workflow action",
    });
    expect(
      await decideRequestAction(
        "gaa",
        IDLE,
        form({ decision: "APPROVE", instance_id: INSTANCE })
      )
    ).toEqual({
      status: "error",
      message: "Not allowed to perform this workflow action",
    });
  });

  it("asks to try again when the API fails", async () => {
    vi.mocked(decide).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
  });

  it("refuses a step that is not the person's own", async () => {
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE, step_id: "forged" })
    );
    expect(result.message).toMatch(NO_LONGER);
    expect(decide).not.toHaveBeenCalled();
  });

  it("returns a request only with a word for its author", async () => {
    const values = { decision: "RETURN", instance_id: INSTANCE };
    for (const note of ["", "   ", "x".repeat(1001)]) {
      const refusal = await decideRequestAction(
        "gaa",
        IDLE,
        form({ ...values, note })
      );
      expect(refusal.status).toBe("error");
    }
    expect(decide).not.toHaveBeenCalled();
    await expect(
      decideRequestAction("gaa", IDLE, form({ ...values, note: " Dates? " }))
    ).rejects.toThrow("redirect:/gaa/approvals?done=returned");
    expect(decide).toHaveBeenCalledWith("tok-1", expect.anything(), {
      action: "RETURN",
      note: "Dates?",
      ruleReason: "",
    });
  });

  it("shows the roster rules that an approval breaks, then takes a reason", async () => {
    const approve = (values: Record<string, string>, before: object = IDLE) =>
      decideRequestAction(
        "gaa",
        before as typeof IDLE,
        form({ decision: "APPROVE", instance_id: INSTANCE, ...values })
      );
    vi.mocked(decide).mockResolvedValue({
      ok: true,
      value: { rules: ["Too few days off"] },
    });
    const broken = await approve({});
    expect(broken).toMatchObject({
      rules: ["Too few days off"],
      status: "error",
    });
    expect(await approve({ rule_reason: "ok" }, broken)).toMatchObject({
      rules: ["Too few days off"],
      status: "error",
    });
    expect(decide).toHaveBeenCalledTimes(1);
    vi.mocked(decide).mockResolvedValue(SAVED);
    await expect(
      approve({ rule_reason: "Covering sick leave" }, broken)
    ).rejects.toThrow("done=approved");
    expect(decide).toHaveBeenLastCalledWith("tok-1", expect.anything(), {
      action: "APPROVE",
      note: "",
      ruleReason: "Covering sick leave",
    });
  });

  it("never decides payroll here", async () => {
    vi.mocked(loadApprovals).mockResolvedValue({
      ok: true,
      value: [
        {
          entity_type: "pay_period",
          instance_id: INSTANCE,
          step_id: STEP,
        } as never,
      ],
    });
    const result = await decideRequestAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(decide).not.toHaveBeenCalled();
  });
});
