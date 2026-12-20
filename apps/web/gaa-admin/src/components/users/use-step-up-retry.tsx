"use client";

import type { ReactNode } from "react";
import { useCallback, useState } from "react";
import { PayrollStepUpForm } from "../hr/payroll/payroll-step-up";

/**
 * The GMS portal's step-up prompt for access writes (#4203). A superuser's role,
 * account or product-access change is refused with 403 `step_up_required` until
 * the session has a fresh authenticator code. The screen calls `ask(retry)` when
 * that happens; `prompt` then shows the same code form the payroll screens use
 * (`POST /auth/sessions/me/step-up`), and a correct code runs `retry` once.
 * Nothing is stored here and the refused action is not repeated on its own.
 */
export function useStepUpRetry(): {
  ask: (retry: () => void) => void;
  cancel: () => void;
  prompt: ReactNode;
  waiting: boolean;
} {
  const [pending, setPending] = useState<(() => void) | null>(null);
  const ask = useCallback((retry: () => void) => setPending(() => retry), []);
  const cancel = useCallback(() => setPending(null), []);
  const prompt = pending ? (
    <section aria-label="Confirm it's you" className="grid gap-2">
      <p className="text-sm" role="status">
        This change needs a fresh two-step check. Enter the code from your
        authenticator app and it will go ahead.
      </p>
      <PayrollStepUpForm
        action="other_admin"
        onVerified={() => {
          setPending(null);
          pending();
        }}
      />
    </section>
  ) : null;
  return { ask, cancel, prompt, waiting: pending !== null };
}
