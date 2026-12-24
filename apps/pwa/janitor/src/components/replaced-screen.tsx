import { useEffect, useState } from "react";
import type { Person } from "@/lib/session";
import { workStore } from "@/lib/work-queue";

const nameOf = (person: Person) => person.fullName || person.email;

/** The keys of this person's work that waits on this phone. */
function waitingOf(person: Person): readonly string[] {
  return workStore(person.id)
    .load()
    .filter((job) => job.status === "pending")
    .map((job) => job.key);
}

/**
 * Somebody else signed in on this phone in another window, so this window holds
 * their session too. Going on as them deletes what the first person still had to
 * send (`use-work-queue.ts`), and signing them out deletes what they had to send.
 * Each says how much. Another window may have added work since, so a press looks
 * again: when there is more than the screen said, it says so and waits for a new press.
 */
export function ReplacedScreen(props: {
  readonly before: Person;
  readonly busy: boolean;
  readonly onGoOn: () => void;
  readonly onSignOut: () => void;
  readonly person: Person;
}) {
  // Not read on each paint: signing out deletes one of the two while the screen is
  // still here. A browser tells this window of what the others store.
  const [mine, setMine] = useState(() => waitingOf(props.before));
  const [theirs, setTheirs] = useState(() => waitingOf(props.person));

  const { before, person } = props;
  useEffect(() => {
    const read = () => {
      setMine(waitingOf(before));
      setTheirs(waitingOf(person));
    };
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [before, person]);

  function goOn() {
    const now = waitingOf(props.before);
    if (now.every((key) => mine.includes(key))) {
      props.onGoOn();
    } else {
      setMine(now);
    }
  }

  function signOut() {
    const now = waitingOf(props.person);
    if (now.every((key) => theirs.includes(key))) {
      props.onSignOut();
    } else {
      setTheirs(now);
    }
  }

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
        {mine.length > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {mine.length} waiting to send for {nameOf(props.before)}. Going on
            as {name} deletes it. To keep it, sign {name} out and sign in again
            as {nameOf(props.before)}.
          </p>
        ) : null}
        {theirs.length > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {theirs.length} waiting to send for {name}. Signing {name} out
            deletes it.
          </p>
        ) : null}
      </div>
      <button
        className={`bg-pwa-accent text-pwa-on-accent ${button}`}
        disabled={props.busy}
        onClick={goOn}
        type="button"
      >
        Go on as {name}
      </button>
      <button
        className={`border-pwa-muted border-2 ${button}`}
        disabled={props.busy}
        onClick={signOut}
        type="button"
      >
        Sign {name} out
      </button>
    </section>
  );
}
