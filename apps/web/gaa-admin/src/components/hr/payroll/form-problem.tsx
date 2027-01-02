"use client";

import { reportError } from "@/lib/report-error";
import { describePayrollFailure } from "./payroll-failure";
import { PayrollProblem } from "./payroll-states";
import { PayrollStepUpForm } from "./payroll-step-up";

/** Why a payroll form was not saved. */
export type FormProblem = {
  mfa: boolean;
  /** The API wants a fresh code first. */
  stepUp?: boolean;
  text: string;
} | null;

export function problemFrom(error: unknown, area: string): FormProblem {
  const failure = describePayrollFailure(error);
  if (failure.kind === "unexpected") {
    reportError(error, area);
  }
  return {
    mfa: failure.kind === "mfa",
    stepUp: failure.kind === "step_up",
    text: failure.message,
  };
}

/** The problem, inside the form. */
export function FormNotice({
  problem,
  securityUrl,
}: {
  problem: FormProblem;
  securityUrl: string;
}) {
  return problem ? (
    <PayrollProblem securityUrl={problem.mfa ? securityUrl : undefined}>
      {problem.text}
    </PayrollProblem>
  ) : null;
}

/** The code form, after the form it belongs to: a form cannot stand in a form. */
export function FormStepUp({ problem }: { problem: FormProblem }) {
  return problem?.stepUp ? (
    <div className="space-y-2">
      {/* A passkey is asked for on another page, and what was typed would be gone. */}
      <PayrollStepUpForm offerPasskey={false} />
      <p className="text-muted-foreground text-sm">
        To use a passkey, open Pay rates in another tab and confirm there. Then
        save here again.
      </p>
    </div>
  ) : null;
}
