import { AuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { reportError } from "@/lib/report-error";
import { loadApprovalPolicies, saveApprovalPolicy } from "./hr-setup-policies";

vi.mock("server-only", () => ({}));
vi.mock("@barrelsgd/auth/server", () => ({ authApiFetch: vi.fn() }));
vi.mock("@/lib/auth-config", () => ({ getAuthConfig: () => ({}) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const KEY = "hr:gaa-ops:LEAVE_REQUEST";
const FLAGS = { allowSelfApproval: false, requireDistinctApprovers: true };

beforeEach(() => {
  vi.mocked(authApiFetch).mockReset();
  vi.mocked(reportError).mockReset();
});

describe("loadApprovalPolicies", () => {
  it("reads the organisation's policies", async () => {
    vi.mocked(authApiFetch).mockResolvedValue([]);
    expect(await loadApprovalPolicies("tok", "org-1")).toEqual({
      ok: true,
      policies: [],
    });
    expect(vi.mocked(authApiFetch).mock.calls[0]?.[1]).toBe(
      "/hr/setup/policies?organisation_id=org-1"
    );
  });

  it("treats 403 as not an administrator, unreported", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(403, "no"));
    expect(await loadApprovalPolicies("tok", "org-1")).toEqual({
      ok: false,
      reason: "not-admin",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("reports a 500 by scope and never calls it empty", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(500, "boom"));
    expect(await loadApprovalPolicies("tok", "org-1")).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-setup-policies"
    );
  });
});

describe("saveApprovalPolicy", () => {
  it("puts both flags to the encoded policy key", async () => {
    vi.mocked(authApiFetch).mockResolvedValue({ key: KEY });
    const outcome = await saveApprovalPolicy("tok", KEY, {
      allowSelfApproval: true,
      requireDistinctApprovers: false,
    });
    expect(outcome.ok).toBe(true);
    const [, path, , init] = vi.mocked(authApiFetch).mock.calls[0] ?? [];
    expect(path).toBe(`/hr/setup/policies/${encodeURIComponent(KEY)}`);
    expect(init).toMatchObject({
      method: "PUT",
      body: { allow_self_approval: true, require_distinct_approvers: false },
    });
  });

  it("tells a step-up refusal apart from other 403s", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(
      new AuthApiError(403, "Fresh step-up required", [], "step_up_required")
    );
    expect(await saveApprovalPolicy("tok", KEY, FLAGS)).toEqual({
      ok: false,
      reason: "step-up",
    });
    expect(reportError).not.toHaveBeenCalled();
  });

  it("passes on the API's own sentence for a missing weaken key", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(
      new AuthApiError(403, "Missing permission: hr.approval_policy.weaken")
    );
    expect(await saveApprovalPolicy("tok", KEY, FLAGS)).toEqual({
      ok: false,
      reason: "refused",
      message: "Missing permission: hr.approval_policy.weaken",
    });
  });

  it("reports an unexpected failure by scope only", async () => {
    vi.mocked(authApiFetch).mockRejectedValue(new AuthApiError(500, "boom"));
    expect(await saveApprovalPolicy("tok", KEY, FLAGS)).toEqual({
      ok: false,
      reason: "unavailable",
    });
    expect(reportError).toHaveBeenCalledWith(
      expect.anything(),
      "hr-setup-policy-save"
    );
  });
});
