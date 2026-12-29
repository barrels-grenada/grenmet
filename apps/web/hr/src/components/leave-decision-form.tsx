"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState } from "react";
import { decideLeaveAction } from "@/app/[orgSlug]/leave/approvals/actions";
import { AccountForm } from "@/components/account-form";
import { SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * Approve and Decline for one leave request. A plain form with a Server Action,
 * so it works with scripts off; the request id is the only thing sent, the step
 * is read again on the server.
 */
export function LeaveDecisionForm({
  approveLabel,
  canDecline,
  instanceId,
  label,
  orgSlug,
}: {
  approveLabel: string;
  canDecline: boolean;
  instanceId: string;
  label: string;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    decideLeaveAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm action={action} className="grid gap-2" state={state}>
      <input name="instance_id" type="hidden" value={instanceId} />
      <div className="flex flex-wrap gap-2">
        <Button
          aria-label={`${approveLabel} ${label}`}
          disabled={pending}
          name="decision"
          type="submit"
          value="APPROVE"
        >
          {approveLabel}
        </Button>
        {canDecline ? (
          <Button
            aria-label={`Decline ${label}`}
            disabled={pending}
            name="decision"
            type="submit"
            value="REJECT"
            variant="outline"
          >
            Decline
          </Button>
        ) : null}
      </div>
      <SetupMessage state={state} />
    </AccountForm>
  );
}
