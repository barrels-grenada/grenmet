"use client";

// Confirm from the Today list. Only owners and admins see it; the same server
// action as the booking page runs (it re-checks session, role and the API's
// rules), and its words are shown right under the row, because the row may
// stay (accepted, awaiting payment) or go (confirmed) once the page refreshes.

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState } from "react";
import { confirmBookingAction } from "@/app/studio/[orgSlug]/bookings/[id]/actions";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";

export function ConfirmInline({
  bookingId,
  customer,
  orgSlug,
}: Readonly<{ bookingId: string; customer: string; orgSlug: string }>) {
  const [state, formAction, pending] = useActionState<ActionState>(
    () => confirmBookingAction(orgSlug, bookingId),
    IDLE
  );
  return (
    <form action={formAction} className="flex flex-col items-end gap-1">
      <Button
        aria-label={`Confirm ${customer}'s booking`}
        className="min-h-11"
        disabled={pending}
        size="touch"
        type="submit"
      >
        {pending ? "Confirming..." : "Confirm"}
      </Button>
      {state.status === "success" ? (
        <p className="text-foreground text-xs" role="status">
          {state.message}
        </p>
      ) : null}
      {state.status === "error" ? (
        <p className="text-destructive text-xs" role="alert">
          {`${state.message} ${state.nextStep}`}
        </p>
      ) : null}
    </form>
  );
}
