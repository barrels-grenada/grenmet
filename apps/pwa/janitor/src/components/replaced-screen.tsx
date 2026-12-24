import { useState } from "react";
import type { Person } from "@/lib/session";
import { workStore } from "@/lib/work-queue";

const nameOf = (person: Person) => person.fullName || person.email;

/** How much of this person's work waits on this phone. */
function waitingOf(person: Person): number {
  return workStore(person.id)
    .load()
    .filter((job) => job.status === "pending").length;
}

/**
 * Somebody else signed in on this phone in another window, so this window holds
 * their session too. Going on as them deletes what the first person still had to
 * send (`use-work-queue.ts`), and signing them out deletes what they had to send.
 * Each says how much.
 */
export function ReplacedScreen(props: {
  readonly before: Person;
  readonly busy: boolean;
  readonly onGoOn: () => void;
  readonly onSignOut: () => void;
  readonly person: Person;
}) {
  // Read once: signing out deletes one of the two while the screen is still here.
  const [waiting] = useState(() => waitingOf(props.before));
  const [theirs] = useState(() => waitingOf(props.person));
  const name = nameOf(props.person);
  const button =
    "min-h-14 rounded-xl px-5 py-2 text-lg font-semibold break-words disabled:opacity-60";
  return (
    <section className="flex flex-col gap-3">
      <div
        className="bg-pwa-surface flex flex-col gap-2 rounded-xl p-4 text-lg break-words"
        role="alert"
      >
        <p>{name} signed in on this phone.</p>
        {waiting > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {waiting} waiting to send for {nameOf(props.before)}. Going on as{" "}
            {name} deletes it. To keep it, sign {name} out and sign in again as{" "}
            {nameOf(props.before)}.
          </p>
        ) : null}
        {theirs > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {theirs} waiting to send for {name}. Signing {name} out deletes it.
          </p>
        ) : null}
      </div>
      <button
        className={`bg-pwa-accent text-pwa-on-accent ${button}`}
        disabled={props.busy}
        onClick={props.onGoOn}
        type="button"
      >
        Go on as {name}
      </button>
      <button
        className={`border-pwa-muted border-2 ${button}`}
        disabled={props.busy}
        onClick={props.onSignOut}
        type="button"
      >
        Sign {name} out
      </button>
    </section>
  );
}
