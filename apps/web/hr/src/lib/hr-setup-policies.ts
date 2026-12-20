import "server-only";
import type { PolicyPublic } from "@barrelsgd/api-client";
import {
  hrGetSetupPoliciesStatus200Schema,
  hrUpdateSetupPolicyStatus200Schema,
  policyInputSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type PoliciesLoad =
  | { ok: true; policies: PolicyPublic[] }
  /** The API refused (needs `hr.setup.manage` here). Expected, not reported. */
  | { ok: false; reason: "not-admin" }
  | { ok: false; reason: "not-found" }
  | { ok: false; reason: "unavailable" };

/** The organisation's approval policies (`GET /hr/setup/policies`). */
export async function loadApprovalPolicies(
  accessToken: string,
  organisationId: string
): Promise<PoliciesLoad> {
  try {
    const policies = await authApiFetch(
      getAuthConfig(),
      `/hr/setup/policies?${new URLSearchParams({ organisation_id: organisationId })}`,
      {
        parse: (payload: unknown) =>
          hrGetSetupPoliciesStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, policies };
  } catch (error) {
    if (isAuthApiError(error)) {
      if (error.status === 403) {
        return { ok: false, reason: "not-admin" };
      }
      if (error.status === 404) {
        return { ok: false, reason: "not-found" };
      }
    }
    reportError(error, "hr-setup-policies");
    return { ok: false, reason: "unavailable" };
  }
}

export interface PolicyFlags {
  allowSelfApproval: boolean;
  requireDistinctApprovers: boolean;
}

/** A save, or the API asking for a fresh two-step sign-in first. */
export type PolicySaveOutcome =
  | WriteOutcome<PolicyPublic>
  | { ok: false; reason: "step-up" };

/**
 * Save both flags of one policy (`PUT /hr/setup/policies/{key}`, `hr.setup.manage`).
 * Turning self-approval on or distinct approvers off also needs
 * `hr.approval_policy.weaken` and a fresh step-up; the API decides both (a missing
 * key is its own sentence, a stale step-up is told apart as `step-up`).
 */
export async function saveApprovalPolicy(
  accessToken: string,
  key: string,
  flags: PolicyFlags
): Promise<PolicySaveOutcome> {
  const parsed = policyInputSchema.safeParse({
    allow_self_approval: flags.allowSelfApproval,
    require_distinct_approvers: flags.requireDistinctApprovers,
  });
  if (!parsed.success) {
    return { ok: false, reason: "invalid" };
  }
  let stepUp = false;
  const outcome = await runWrite("hr-setup-policy-save", async () => {
    try {
      return await authApiFetch(
        getAuthConfig(),
        `/hr/setup/policies/${encodeURIComponent(key)}`,
        {
          parse: (payload: unknown) =>
            hrUpdateSetupPolicyStatus200Schema.parse(payload),
        },
        { accessToken, method: "PUT", body: parsed.data }
      );
    } catch (error) {
      if (
        isAuthApiError(error) &&
        error.status === 403 &&
        error.code === "step_up_required"
      ) {
        stepUp = true;
      }
      throw error;
    }
  });
  return stepUp ? { ok: false, reason: "step-up" } : outcome;
}
