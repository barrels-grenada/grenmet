import {
  StillSignedIn,
  WaitingWorkQuestion,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import { Body, Button, Foot, Middle, Title } from "@/components/ui";
import { countedFor, nameOf } from "@/lib/counted";
import type { Gate, StillHere } from "@/lib/gate";
import type { Person } from "@/lib/session";
import type { CountedJob } from "@/lib/work-queue";

/** Somebody signed in while work of other people is still on the phone. */
export function AskScreen({
  gate,
  onGoOn,
  onStay,
}: {
  readonly gate: Extract<Gate, { name: "ask" }>;
  readonly onGoOn: (counted: readonly CountedJob[]) => unknown;
  readonly onStay: () => unknown;
}) {
  const { before, login } = gate;
  return (
    <Body>
      <Middle>
        <Title>Not everything was sent</Title>
        <WaitingWorkQuestion
          before={before && nameOf(before)}
          onGoOn={onGoOn}
          onStay={onStay}
          person={login.user.full_name || login.user.email}
          work={() => countedFor((owner) => owner !== login.user.id, [before])}
        />
      </Middle>
    </Body>
  );
}

/** Seen when the person comes back from the signed-out page, or it did not open. */
export function StayedScreen({
  onGoOn,
  person,
}: {
  readonly onGoOn: () => void;
  readonly person: Person | null;
}) {
  const name = person && nameOf(person);
  return (
    <>
      <Body>
        <Middle>
          <Title>
            {name ?? "The person before you"} is still signed in on this phone
          </Title>
        </Middle>
      </Body>
      <Foot last>
        <Button look="primary" onPress={onGoOn}>
          {name ? `Go on as ${name}` : "Go on"}
        </Button>
      </Foot>
    </>
  );
}

/** On the sign-in screen: whose session is still here, and the way to end it. */
export function StillHerePart({
  onSignOut,
  still,
}: {
  readonly onSignOut: (counted: readonly CountedJob[]) => unknown;
  readonly still: StillHere;
}) {
  const { ownerId, person } = still;
  return (
    <StillSignedIn
      failed={!still.afterSignOut}
      key={person?.id}
      name={person && nameOf(person)}
      onSignOut={onSignOut}
      // Without a name the person cannot know whose it is, so all of it is said.
      work={() =>
        countedFor((owner) => person === null || owner === ownerId, [person])
      }
    />
  );
}
