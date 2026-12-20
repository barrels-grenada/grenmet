"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState } from "react";
import { decideLeaveAction } from "@/app/[orgSlug]/leave/approvals/actions";
import { SetupMessage } from "@/components/setup-field";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

/**
 * Approve and Decline for one leave request. A plain form with a Server Action,
 * so it works with scripts off; the request id is the only thing sent, the step
 * is read again on the server.
 */
export function LeaveDecisionForm({
  instanceId,
  label,
  orgSlug,
}: {
  instanceId: string;
  label: string;
  orgSlug: string;
}) {
  const [state, action, pending] = useActionState<SetupFormState, FormData>(
    decideLeaveAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <form action={action} className="grid gap-2">
      <input name="instance_id" type="hidden" value={instanceId} />
      <div className="flex flex-wrap gap-2">
        <Button
          aria-label={`Approve ${label}`}
          disabled={pending}
          name="decision"
          type="submit"
          value="APPROVE"
        >
          Approve
        </Button>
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
      </div>
      <SetupMessage state={state} />
    </form>
  );
}
