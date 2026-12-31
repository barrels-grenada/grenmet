import { useCounted } from "@barrelsgd/pwa-kit/components/shared-phone";
import { Sheet } from "@barrelsgd/pwa-kit/components/sheet";
import { useState } from "react";
import { Button, ErrorLine } from "@/components/ui";
import { unsentText } from "@/components/waiting-work";
import { countedFor } from "@/lib/counted";
import type { Work } from "@/lib/use-work";
import type { CountedJob } from "@/lib/work-queue";

export type OnSignOut = (counted: readonly CountedJob[]) => unknown;

/**
 * Sign out. What it would delete is said first, and it deletes just that: when more
 * came in since, a press says so and waits for a new one.
 */
export function SignOut({
  busy,
  onSignOut,
  ownerId,
  work,
}: {
  readonly busy: boolean;
  readonly onSignOut: OnSignOut;
  readonly ownerId: string;
  readonly work: Work;
}) {
  const [asking, setAsking] = useState(false);
  const { outbox } = work;
  const own = useCounted(
    () => countedFor((owner) => owner === ownerId, [], outbox),
    outbox?.subscribe
  );
  const unsent = unsentText(own.shown.map(({ job }) => job));
  const waits = busy || own.busy;
  const leave = () =>
    void own.press((counted) => {
      setAsking(false);
      return onSignOut(counted);
    });
  return (
    <div className="flex flex-col gap-2.5">
      {unsent ? <ErrorLine>{unsent}. Signing out deletes it.</ErrorLine> : null}
      <Button disabled={waits} onPress={unsent ? () => setAsking(true) : leave}>
        {waits ? "Signing out…" : "Sign out"}
      </Button>
      <Sheet
        onClose={() => setAsking(false)}
        open={asking}
        title="Delete what was not sent?"
      >
        <p>
          {unsent
            ? `${unsent}. If you sign out now, Transport never gets what is waiting. Wait for signal first.`
            : "Nothing waits any more."}
        </p>
        <Button disabled={waits} onPress={leave}>
          Sign out and delete
        </Button>
        <Button look="primary" onPress={() => setAsking(false)}>
          Stay signed in
        </Button>
      </Sheet>
    </div>
  );
}
