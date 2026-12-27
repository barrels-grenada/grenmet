import { hrApiErrorMessage } from "@/components/hr/api-error";
import { pageAccountReason } from "@/lib/page-account";

export type PayrollFailureKind =
  | "mfa"
  | "step_up"
  | "forbidden"
  | "not_found"
  | "conflict"
  | "invalid"
  | "rate_limited"
  | "unexpected";

export interface PayrollFailure {
  kind: PayrollFailureKind;
  message: string;
}

const MFA_DETAIL =
  /two-step verification|sign in again with your authenticator/iu;

/**
 * Error bodies from text responses (CSV and PDF downloads) arrive as a string,
 * so the JSON `detail` must be read from the text before the shared helper runs.
 */
function detailOf(error: unknown): string {
  if (
    error &&
    typeof error === "object" &&
    "data" in error &&
    typeof error.data === "string"
  ) {
    try {
      const parsed: unknown = JSON.parse(error.data);
      if (
        parsed &&
        typeof parsed === "object" &&
        "detail" in parsed &&
        typeof parsed.detail === "string"
      ) {
        return parsed.detail;
      }
    } catch {
      return error.data;
    }
  }
  return hrApiErrorMessage(error);
}

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

const STEP_UP_CODE = "step_up_required";

/** The error's `code`, from a JSON body or from a text body (CSV and PDF downloads). */
function codeOf(error: unknown): unknown {
  if (!error || typeof error !== "object") return undefined;
  let body: unknown = "data" in error ? error.data : undefined;
  if (typeof body === "string") {
    try {
      body = JSON.parse(body);
    } catch {
      return undefined;
    }
  }
  if (body && typeof body === "object" && "code" in body) return body.code;
  return "code" in error ? error.code : undefined;
}

/** True for the API's 403 `step_up_required`: a fresh authenticator code is asked for (#3934). */
export function isStepUpRequired(error: unknown): boolean {
  return statusOf(error) === 403 && codeOf(error) === STEP_UP_CODE;
}

/** True when the API asks for a fresh two-step verification sign-in. */
export function isMfaRequired(error: unknown): boolean {
  return (
    statusOf(error) === 403 &&
    !isStepUpRequired(error) &&
    MFA_DETAIL.test(detailOf(error))
  );
}

/** Plain-language outcome for a failed payroll request. */
export function describePayrollFailure(error: unknown): PayrollFailure {
  const status = statusOf(error);
  if (isStepUpRequired(error)) {
    return {
      kind: "step_up",
      message:
        "Confirm it is you with a current code from your authenticator app, then try again.",
    };
  }
  if (isMfaRequired(error)) {
    return {
      kind: "mfa",
      message:
        "Two-step verification is needed for this. Confirm with your authenticator app or a recovery code, then try again.",
    };
  }
  if (status === 403) {
    return {
      kind: "forbidden",
      message: "You do not have permission for this action.",
    };
  }
  if (status === 404) {
    return {
      kind: "not_found",
      message: "This was not found, or you do not have payroll access to it.",
    };
  }
  if (status === 409) {
    return { kind: "conflict", message: detailOf(error) };
  }
  if (status === 400 || status === 422) {
    return { kind: "invalid", message: detailOf(error) };
  }
  if (status === 429) {
    return {
      kind: "rate_limited",
      message: "Too many attempts. Wait a minute and try again.",
    };
  }
  return {
    kind: "unexpected",
    message: pageAccountReason(error) ?? "Something went wrong. Try again.",
  };
}
