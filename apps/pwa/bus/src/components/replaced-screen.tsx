import {
  useCounted,
  workWords,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import { Body, Button, Foot, Title } from "@/components/ui";
import { countedFor, nameOf } from "@/lib/counted";
import type { PersonChange } from "@/lib/session";
import type { CountedJob } from "@/lib/work-queue";

/**
 * Somebody else signed in on this phone in another window, so this window holds
 * their session too. Going on as them deletes the work of everybody else on the
 * phone, and signing them out deletes theirs. Each says how much, and deletes just
 * that: when another window added more since, a press says so and waits for a new one.
 */
export function ReplacedScreen({
  busy,
  onGoOn,
  onSignOut,
  who,
}: {
  readonly busy: boolean;
  readonly onGoOn: (counted: readonly CountedJob[]) => unknown;
  readonly onSignOut: (counted: readonly CountedJob[]) => unknown;
  readonly who: PersonChange;
}) {
  const { before, beforeId, person } = who;
  // Opened without signal, the phone knew the first person's id and no name.
  const first = before ? nameOf(before) : "the person before";
  const people = [{ email: "", fullName: first, id: beforeId }, person];
  const others = useCounted(() =>
    countedFor((owner) => owner !== person.id, people)
  );
  const theirs = useCounted(() =>
    countedFor((owner) => owner === person.id, people)
  );
  const name = nameOf(person);
  const waits = busy || others.busy || theirs.busy;
  return (
    <>
      <Body>
        <div className="flex flex-col gap-3 text-lg break-words" role="alert">
          <Title>{name} signed in on this phone</Title>
          {others.shown.length > 0 ? (
            <p className="text-pwa-bad font-semibold">
              {workWords(others.shown)} Going on as {name} deletes it. To keep
              it, sign {name} out and sign in again as {first}.
            </p>
          ) : null}
          {theirs.shown.length > 0 ? (
            <p className="text-pwa-bad font-semibold">
              {workWords(theirs.shown)} Signing {name} out deletes it.
            </p>
          ) : null}
        </div>
      </Body>
      <Foot last>
        <Button
          disabled={waits}
          look="primary"
          onPress={() => void others.press(onGoOn)}
        >
          Go on as {name}
        </Button>
        <Button disabled={waits} onPress={() => void theirs.press(onSignOut)}>
          Sign {name} out
        </Button>
      </Foot>
    </>
  );
}
