"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState, useState } from "react";
import { SettingsResult } from "@/components/studio/settings/settings-ui";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { removeWaitlistEntryAction } from "./actions";

/**
 * Removes one waitlist entry. The first press asks in place ("They will not be
 * emailed"); nothing is sent until the second press.
 */
export function RemoveWaitlistEntry({
  entryId,
  name,
  orgSlug,
}: {
  entryId: string;
  name: string;
  orgSlug: string;
}) {
  const [confirming, setConfirming] = useState(false);
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    removeWaitlistEntryAction.bind(null, orgSlug, entryId),
    IDLE
  );

  if (!confirming) {
    return (
      <Button
        onClick={() => setConfirming(true)}
        type="button"
        variant="outline"
      >
        Remove from waitlist
      </Button>
    );
  }

  return (
    <fieldset className="space-y-3">
      <legend className="sr-only">{`Remove ${name}`}</legend>
      <p className="font-medium">
        Remove {name} from the waitlist? They will not be emailed.
      </p>
      <div className="flex flex-wrap gap-2">
        <form action={formAction}>
          <Button disabled={pending} type="submit" variant="destructive">
            {pending ? "Removing…" : "Yes, remove"}
          </Button>
        </form>
        <Button
          onClick={() => setConfirming(false)}
          type="button"
          variant="outline"
        >
          Keep on the waitlist
        </Button>
      </div>
      <SettingsResult pending={pending} state={state} />
    </fieldset>
  );
}
