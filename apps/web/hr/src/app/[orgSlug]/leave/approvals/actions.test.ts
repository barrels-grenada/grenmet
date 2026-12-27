import { beforeEach, describe, expect, it, vi } from "vitest";
import { decideLeave, loadLeaveApprovals } from "@/lib/hr-leave-approvals";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { decideLeaveAction } from "./actions";

vi.mock("next/navigation", () => ({
  redirect: vi.fn((to: string) => {
    throw new Error(`redirect:${to}`);
  }),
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
vi.mock("@/lib/hr-leave-approvals", () => ({
  decideLeave: vi.fn(),
  loadLeaveApprovals: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const INSTANCE = "33333333-3333-4333-8333-333333333333";
const STEP = "44444444-4444-4444-8444-444444444444";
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
  vi.mocked(loadLeaveApprovals)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      items: [{ instance_id: INSTANCE, step_id: STEP } as never],
    });
  vi.mocked(decideLeave).mockReset().mockResolvedValue({ ok: true });
});

describe("decideLeaveAction", () => {
  it("approves with the step read from the inbox, not the form", async () => {
    await expect(
      decideLeaveAction(
        "gaa",
        IDLE,
        form({ decision: "APPROVE", instance_id: INSTANCE, step_id: "forged" })
      )
    ).rejects.toThrow("redirect:/gaa/leave/approvals?done=approved");
    expect(loadLeaveApprovals).toHaveBeenCalledWith("tok-1", "org-1");
    expect(decideLeave).toHaveBeenCalledWith(
      "tok-1",
      expect.objectContaining({ step_id: STEP }),
      "APPROVE"
    );
  });

  it("declines as a rejection", async () => {
    await expect(
      decideLeaveAction(
        "gaa",
        IDLE,
        form({ decision: "REJECT", instance_id: INSTANCE })
      )
    ).rejects.toThrow("redirect:/gaa/leave/approvals?done=declined");
    expect(decideLeave).toHaveBeenCalledWith(
      "tok-1",
      expect.anything(),
      "REJECT"
    );
  });

  it("refuses a request that is not in this organisation's own list", async () => {
    const result = await decideLeaveAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: "someone-elses" })
    );
    expect(result.status).toBe("error");
    expect(result.message).toMatch(NO_LONGER);
    expect(decideLeave).not.toHaveBeenCalled();
  });

  it("refuses to decline a recording step", async () => {
    vi.mocked(loadLeaveApprovals).mockResolvedValue({
      ok: true,
      items: [
        { instance_id: INSTANCE, step_id: STEP, purpose: "RECORDING" } as never,
      ],
    });
    const result = await decideLeaveAction(
      "gaa",
      IDLE,
      form({ decision: "REJECT", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(decideLeave).not.toHaveBeenCalled();
  });

  it("refuses an organisation outside the person's list", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    } as never);
    const result = await decideLeaveAction(
      "other",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(loadLeaveApprovals).not.toHaveBeenCalled();
    expect(decideLeave).not.toHaveBeenCalled();
  });

  it("refuses an unknown decision before any read", async () => {
    const result = await decideLeaveAction(
      "gaa",
      IDLE,
      form({ decision: "RETURN", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
    expect(decideLeave).not.toHaveBeenCalled();
  });

  it("shows the API's refusal in its own words", async () => {
    vi.mocked(decideLeave).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Not allowed to perform this workflow action",
    });
    expect(
      await decideLeaveAction(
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
    vi.mocked(decideLeave).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const result = await decideLeaveAction(
      "gaa",
      IDLE,
      form({ decision: "APPROVE", instance_id: INSTANCE })
    );
    expect(result.status).toBe("error");
  });
});
