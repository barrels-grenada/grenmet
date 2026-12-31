import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  loadApprovalPolicies,
  saveApprovalPolicy,
} from "@/lib/hr-setup-policies";
import { confirmStepUp } from "@/lib/hr-step-up";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import { savePolicyAction } from "./actions";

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
vi.mock("@/lib/hr-setup-policies", () => ({
  loadApprovalPolicies: vi.fn(),
  saveApprovalPolicy: vi.fn(),
}));
vi.mock("@/lib/hr-step-up", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/hr-step-up")>()),
  confirmStepUp: vi.fn(),
}));

const ORG = { id: "org-1", slug: "gaa", name: "GAA", scope: "ALL" as const };
const IDLE = { status: "idle" as const, message: "" };
const EXPIRED = /not right or has expired/u;
const AUTH_CODE = /authenticator code/iu;
const KEY = "hr:gaa-ops:LEAVE_REQUEST";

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
  vi.mocked(loadApprovalPolicies)
    .mockReset()
    .mockResolvedValue({
      ok: true,
      policies: [
        {
          key: KEY,
          allow_self_approval: false,
          require_distinct_approvers: true,
        },
      ],
    });
  vi.mocked(saveApprovalPolicy)
    .mockReset()
    .mockResolvedValue({ ok: true, value: {} as never });
  vi.mocked(confirmStepUp).mockReset().mockResolvedValue("verified");
});

describe("savePolicyAction", () => {
  it("saves a safe change with no code asked for", async () => {
    // Unchecked boxes are absent from the form: both flags off, distinct on.
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, distinct: "on" })
    );
    expect(result.status).toBe("done");
    expect(saveApprovalPolicy).toHaveBeenCalledWith("tok-1", KEY, {
      allowSelfApproval: false,
      requireDistinctApprovers: true,
    });
    expect(confirmStepUp).not.toHaveBeenCalled();
  });

  it("refuses a foreign slug, reading and writing nothing", async () => {
    vi.mocked(resolveOrganisationAccess).mockResolvedValue({
      state: "not-granted",
      organisations: [ORG],
    } as never);
    const result = await savePolicyAction("zzz", IDLE, form({ key: KEY }));
    expect(result.status).toBe("error");
    expect(loadApprovalPolicies).not.toHaveBeenCalled();
    expect(saveApprovalPolicy).not.toHaveBeenCalled();
  });

  it("refuses a policy key that is not in this organisation", async () => {
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: "hr:other-org-dept:LEAVE_REQUEST" })
    );
    expect(result.status).toBe("error");
    expect(saveApprovalPolicy).not.toHaveBeenCalled();
  });

  it("checks the authenticator code first when a code is given", async () => {
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, self: "on", code: "123 456" })
    );
    expect(confirmStepUp).toHaveBeenCalledWith(
      "tok-1",
      "123456",
      "other_admin"
    );
    expect(saveApprovalPolicy).toHaveBeenCalledWith("tok-1", KEY, {
      allowSelfApproval: true,
      requireDistinctApprovers: false,
    });
    expect(result.status).toBe("done");
  });

  it("does not save when the code is wrong", async () => {
    vi.mocked(confirmStepUp).mockResolvedValue("wrong-code");
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, self: "on", code: "123456" })
    );
    expect(result.status).toBe("error");
    expect(result.message).toMatch(EXPIRED);
    expect(saveApprovalPolicy).not.toHaveBeenCalled();
  });

  it("says to enter a code when the API asks for a step-up", async () => {
    vi.mocked(saveApprovalPolicy).mockResolvedValue({
      ok: false,
      reason: "step-up",
    });
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, self: "on" })
    );
    expect(result.status).toBe("error");
    expect(result.message).toMatch(AUTH_CODE);
  });

  it("shows the API's refusal for a missing permission", async () => {
    vi.mocked(saveApprovalPolicy).mockResolvedValue({
      ok: false,
      reason: "refused",
      message: "Missing permission: hr.approval_policy.weaken",
    });
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, self: "on" })
    );
    expect(result).toEqual({
      status: "error",
      message: "Missing permission: hr.approval_policy.weaken",
    });
  });

  it("does not claim success when the save is unavailable", async () => {
    vi.mocked(saveApprovalPolicy).mockResolvedValue({
      ok: false,
      reason: "unavailable",
    });
    const result = await savePolicyAction(
      "gaa",
      IDLE,
      form({ key: KEY, distinct: "on" })
    );
    expect(result.status).toBe("error");
  });
});
