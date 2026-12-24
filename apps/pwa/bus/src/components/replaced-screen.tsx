import { useEffect, useState } from "react";
import { Body, Button, Foot, Title } from "@/components/ui";
import type { Person, PersonChange } from "@/lib/session";
import { waitingKeys } from "@/lib/work-queue";

const nameOf = (person: Person) => person.fullName || person.email;

/**
 * Somebody else signed in on this phone in another window, so this window holds
 * their session too. Going on as them deletes what the first person still had to
 * send (`use-work.ts`), and signing them out deletes what they had to send. Each
 * says how much. Another window may have added work since, so a press looks
 * again: when there is more than the screen said, it says so and waits for a new
 * press.
 */
export function ReplacedScreen({
  busy,
  onGoOn,
  onSignOut,
  who,
}: {
  readonly busy: boolean;
  readonly onGoOn: () => void;
  readonly onSignOut: () => void;
  readonly who: PersonChange;
}) {
  const { before, beforeId, person } = who;
  // Not read on each paint: signing out deletes one of the two while the screen
  // is still here. A browser tells this window of what the others store.
  const [mine, setMine] = useState(() => waitingKeys(beforeId));
  const [theirs, setTheirs] = useState(() => waitingKeys(person.id));

  useEffect(() => {
    const read = () => {
      setMine(waitingKeys(beforeId));
      setTheirs(waitingKeys(person.id));
    };
    window.addEventListener("storage", read);
    return () => window.removeEventListener("storage", read);
  }, [beforeId, person.id]);

  function goOn() {
    const now = waitingKeys(beforeId);
    if (now.every((key) => mine.includes(key))) {
      onGoOn();
    } else {
      setMine(now);
    }
  }

  function signOut() {
    const now = waitingKeys(person.id);
    if (now.every((key) => theirs.includes(key))) {
      onSignOut();
    } else {
      setTheirs(now);
    }
  }

  const name = nameOf(person);
  // Opened without signal, the phone knew the first person's id and no name.
  const first = before ? nameOf(before) : "the person before";
  return (
    <>
      <Body>
        <div className="flex flex-col gap-3 text-lg break-words" role="alert">
          <Title>{name} signed in on this phone</Title>
          {mine.length > 0 ? (
            <p className="text-pwa-bad font-semibold">
              {mine.length} waiting to send for {first}. Going on as {name}{" "}
              deletes it. To keep it, sign {name} out and sign in again as{" "}
              {first}.
            </p>
          ) : null}
          {theirs.length > 0 ? (
            <p className="text-pwa-bad font-semibold">
              {theirs.length} waiting to send for {name}. Signing {name} out
              deletes it.
            </p>
          ) : null}
        </div>
      </Body>
      <Foot last>
        <Button disabled={busy} look="primary" onPress={goOn}>
          Go on as {name}
        </Button>
        <Button disabled={busy} onPress={signOut}>
          Sign {name} out
        </Button>
      </Foot>
    </>
  );
}
