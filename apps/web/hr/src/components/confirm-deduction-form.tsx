"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { confirmDeductionAction } from "@/app/[orgSlug]/me/deductions/actions";
import { AccountForm } from "@/components/account-form";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** Confirms one own deduction, which is only then taken from the pay. */
export function ConfirmDeductionForm({
  deductionId,
  name,
  orgSlug,
}: {
  deductionId: string;
  name: string;
  orgSlug: string;
}) {
  const { form, pending, state } = useKeptForm(
    confirmDeductionAction,
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm
      {...form}
      aria-label={`Confirm ${name}`}
      className="grid gap-2 pt-1"
      state={state}
    >
      <HiddenFields values={{ deduction_id: deductionId, org_slug: orgSlug }} />
      <Button
        className="min-h-11 w-fit aria-disabled:opacity-50"
        disabled={pending}
        focusableWhenDisabled
        type="submit"
        variant="outline"
      >
        I confirm this deduction
      </Button>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
