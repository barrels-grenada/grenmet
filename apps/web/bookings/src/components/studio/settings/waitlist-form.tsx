"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useActionState } from "react";
import { setWaitlistAction } from "@/app/studio/[orgSlug]/settings/waitlist-actions";
import type { ActionState } from "@/lib/studio-action-state";
import { IDLE } from "@/lib/studio-action-state";
import { useHydrated } from "@/lib/use-hydrated";
import { keepTyped, SettingsCheck, SettingsResult } from "./settings-ui";

/**
 * The waitlist switch: one checkbox and its own Save button. Off by default;
 * the explanation says what switching it on sends and what it does not do.
 */
export function WaitlistForm({
  enabled,
  orgSlug,
}: {
  enabled: boolean;
  orgSlug: string;
}) {
  const [state, formAction, pending] = useActionState<ActionState, FormData>(
    setWaitlistAction.bind(null, orgSlug),
    IDLE
  );
  const hydrated = useHydrated();
  return (
    <form className="space-y-4" onSubmit={keepTyped(formAction)}>
      <SettingsCheck
        defaultChecked={enabled}
        label="Let customers join a waitlist for a fully booked day"
        name="enabled"
      />
      <p className="text-muted-foreground text-sm">
        A customer who asks for a day with no free times can leave their name
        and email. If a time opens, we email the first few people on the list
        (at most three emails each). The first to book gets the time; nothing is
        held for anyone. Every email has a link to leave the waitlist. Staff can
        see and remove people in the Waitlist page.
      </p>
      <Button disabled={!hydrated || pending} type="submit">
        {pending ? "Saving…" : "Save waitlist setting"}
      </Button>
      <SettingsResult pending={pending} state={state} />
    </form>
  );
}
