import { describe, expect, it } from "vitest";
import {
  describePayrollFailure,
  isMfaRequired,
  isStepUpRequired,
} from "./payroll-failure";

function apiError(status: number, detail: string) {
  return Object.assign(new Error(detail), { status, data: { detail } });
}

describe("describePayrollFailure", () => {
  it("recognises the two-step verification response", () => {
    const error = apiError(
      403,
      "Sign in again with your authenticator or recovery code before using privileged staff tools"
    );
    expect(isMfaRequired(error)).toBe(true);
    expect(describePayrollFailure(error).kind).toBe("mfa");
  });

  it("reads the detail from a text (CSV or PDF) error body", () => {
    const error = Object.assign(new Error("failed"), {
      status: 403,
      data: JSON.stringify({
        detail: "Sign in again with your authenticator or recovery code",
      }),
    });
    expect(describePayrollFailure(error).kind).toBe("mfa");
  });

  it("treats other 403s as forbidden", () => {
    expect(describePayrollFailure(apiError(403, "No")).kind).toBe("forbidden");
  });

  it("keeps the API reason for conflicts", () => {
    const failure = describePayrollFailure(
      apiError(409, "Approve the pay period's quantities first")
    );
    expect(failure.kind).toBe("conflict");
    expect(failure.message).toBe("Approve the pay period's quantities first");
  });

  it("marks anything else as unexpected so the caller reports it", () => {
    expect(describePayrollFailure(new Error("network")).kind).toBe(
      "unexpected"
    );
  });
});

describe("step-up refusals (#3934)", () => {
  const body = {
    detail: "Enter a current authenticator code",
    code: "step_up_required",
  };

  it("recognises a JSON body and a text (CSV or PDF) body", () => {
    const json = Object.assign(new Error("x"), { status: 403, data: body });
    const text = Object.assign(new Error("x"), {
      status: 403,
      data: JSON.stringify(body),
    });
    for (const error of [json, text]) {
      expect(isStepUpRequired(error)).toBe(true);
      expect(isMfaRequired(error)).toBe(false);
      expect(describePayrollFailure(error).kind).toBe("step_up");
    }
  });

  it("is not a step-up when the status or code differs", () => {
    expect(
      isStepUpRequired(
        Object.assign(new Error("x"), { status: 404, data: body })
      )
    ).toBe(false);
    expect(describePayrollFailure(apiError(403, "No")).kind).toBe("forbidden");
  });
});
