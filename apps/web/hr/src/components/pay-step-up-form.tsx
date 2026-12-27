import { confirmPayStepUpAction } from "@/app/[orgSlug]/payroll/step-up-action";
import { startPasskeyStepUpAction } from "@/app/passkey-step-up-actions";
import { AccountForm } from "@/components/account-form";
import { PasskeyStepUpButton } from "@/components/passkey-step-up-button";
import type { StepUpResult, StepUpSection } from "@/lib/hr-step-up";
import { STEP_UP_MESSAGES } from "@/lib/hr-step-up";

/** The answer to a confirmation from a page that is not up to date, wherever it lands. */
export function StepUpNotice({
  notice,
}: {
  notice: Exclude<StepUpResult, "verified"> | null;
}) {
  return notice === "other-account" ? (
    <p role="alert">Problem: {STEP_UP_MESSAGES[notice]}</p>
  ) : null;
}

/**
 * Asked when a payroll read was refused with `step_up_required` (#3934): the
 * whole organisation's pay needs a fresh authenticator code. A plain form that
 * posts to a Server Action, so it works with scripts off; it never repeats a
 * read, the page reads again after it.
 */
export function PayStepUpForm({
  notice,
  orgSlug,
  section,
}: {
  notice: Exclude<StepUpResult, "verified"> | null;
  orgSlug: string;
  section: StepUpSection;
}) {
  return (
    <section
      aria-labelledby="step-up-heading"
      className="grid max-w-md gap-2 rounded-md border p-3 text-sm"
    >
      <h2 className="font-semibold" id="step-up-heading">
        Confirm it's you
      </h2>
      <p className="text-muted-foreground" id="step-up-hint">
        Pay for the whole organisation needs a current code from your
        authenticator app, or your passkey. It stays open for a few minutes.
      </p>
      <AccountForm
        action={confirmPayStepUpAction.bind(null, orgSlug, section)}
        className="flex flex-wrap items-end gap-2"
        state={{ message: "", status: "idle" }}
      >
        <label className="grid gap-1">
          Authenticator code
          <input
            aria-describedby="step-up-hint"
            autoComplete="one-time-code"
            className="bg-background rounded-md border px-2.5 py-1.5 font-mono tracking-widest"
            inputMode="numeric"
            name="code"
            required
            type="text"
          />
        </label>
        <button
          className="hover:bg-muted min-h-11 rounded-md border px-3 py-1.5 text-sm"
          type="submit"
        >
          Verify code
        </button>
      </AccountForm>
      <PasskeyStepUpButton
        action={startPasskeyStepUpAction.bind(null, orgSlug, section)}
        returnPath={`/${orgSlug}/payroll/${section}`}
      />
      {notice && notice !== "other-account" ? (
        <p role="alert">Problem: {STEP_UP_MESSAGES[notice]}</p>
      ) : null}
    </section>
  );
}
