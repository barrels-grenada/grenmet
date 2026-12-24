import {
  useCounted,
  workWords,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import { countedFor } from "@/lib/counted";
import type { Person } from "@/lib/session";
import type { CountedJob } from "@/lib/work-queue";

const nameOf = (person: Person) => person.fullName || person.email;

/**
 * Somebody else signed in on this phone in another window, so this window holds
 * their session too. Going on as them deletes the work of everybody else on the
 * phone, and signing them out deletes theirs. Each says how much, and deletes just
 * that: when another window added more since, a press says so and waits for a new one.
 */
export function ReplacedScreen(props: {
  readonly before: Person;
  readonly busy: boolean;
  readonly onGoOn: (counted: readonly CountedJob[]) => unknown;
  readonly onSignOut: (counted: readonly CountedJob[]) => unknown;
  readonly person: Person;
}) {
  const { before, person } = props;
  const people = [before, person];
  const others = useCounted(() =>
    countedFor((owner) => owner !== person.id, people)
  );
  const theirs = useCounted(() =>
    countedFor((owner) => owner === person.id, people)
  );
  const name = nameOf(person);
  const button =
    "min-h-14 rounded-xl px-5 py-2 text-lg font-semibold break-words disabled:opacity-60";
  const busy = props.busy || others.busy || theirs.busy;
  return (
    <section className="flex flex-col gap-3">
      <div
        className="bg-pwa-surface flex flex-col gap-2 rounded-xl p-4 text-lg break-words"
        role="alert"
      >
        <p>{name} signed in on this phone.</p>
        {others.shown.length > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {workWords(others.shown)} Going on as {name} deletes it. To keep it,
            sign {name} out and sign in again as {nameOf(before)}.
          </p>
        ) : null}
        {theirs.shown.length > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {workWords(theirs.shown)} Signing {name} out deletes it.
          </p>
        ) : null}
      </div>
      <button
        className={`bg-pwa-accent text-pwa-on-accent ${button}`}
        disabled={busy}
        onClick={() => void others.press(props.onGoOn)}
        type="button"
      >
        Go on as {name}
      </button>
      <button
        className={`border-pwa-muted border-2 ${button}`}
        disabled={busy}
        onClick={() => void theirs.press(props.onSignOut)}
        type="button"
      >
        Sign {name} out
      </button>
    </section>
  );
}
