import { useState } from "react";

/*
 * Two screens for a phone that several people use. Both name what a press deletes,
 * and look again at the press: another window may have added work since, and then
 * the screen says so and waits for a new press.
 */

const BUTTON =
  "min-h-14 rounded-xl px-5 py-2 text-lg font-semibold break-words disabled:opacity-60";
const MAIN = `bg-pwa-accent text-pwa-on-accent ${BUTTON}`;
const OTHER = `border-pwa-muted border-2 ${BUTTON}`;

/** The keys of the work a press would delete, read when asked. */
type ReadWaiting = () => readonly string[];

const NOTHING: ReadWaiting = () => [];

/** What a press deletes, in words: work still to send, then refusals nobody dismissed. */
function leftWords(
  name: string,
  waiting: number,
  refused: number,
  waitingWords = "waiting to send"
): string {
  const words: string[] = [];
  if (waiting > 0) {
    words.push(`${waiting} ${waitingWords} for ${name}.`);
  }
  if (refused > 0) {
    words.push(
      `${refused} refused for ${name}, who may not have seen that yet.`
    );
  }
  return words.join(" ");
}

/** The keys shown, and a press that acts only when they are still all there is. */
function useWaiting(waiting: ReadWaiting, refused: ReadWaiting) {
  // A job refused since it was shown as waiting counts as new.
  const read = () => [
    ...waiting().map((key) => `waiting:${key}`),
    ...refused().map((key) => `refused:${key}`),
  ];
  const [shown, setShown] = useState(read);
  const [busy, setBusy] = useState(false);
  return {
    busy,
    refusedCount: shown.filter((key) => key.startsWith("refused:")).length,
    waitingCount: shown.filter((key) => key.startsWith("waiting:")).length,
    press(act: () => void) {
      const now = read();
      if (now.every((key) => shown.includes(key))) {
        setBusy(true);
        act();
      } else {
        setShown(now);
      }
    },
    setBusy,
  };
}

/**
 * Somebody signed in while `before` still has work on the phone that could not be
 * sent. Nothing is deleted before the answer.
 */
export function WaitingWorkQuestion({
  before,
  onGoOn,
  onStay,
  person,
  refused = NOTHING,
  waiting,
}: {
  /** Null when the phone could not ask who it is (no connection). */
  readonly before: string | null;
  readonly onGoOn: () => void;
  readonly onStay: () => void;
  readonly person: string;
  /** Work the server refused whose notice is still on the phone. */
  readonly refused?: ReadWaiting;
  readonly waiting: ReadWaiting;
}) {
  const { busy, press, refusedCount, setBusy, waitingCount } = useWaiting(
    waiting,
    refused
  );
  const first = before ?? "the person before you";
  return (
    <section className="flex flex-col gap-3">
      <p
        className="bg-pwa-surface rounded-xl p-4 text-lg font-semibold break-words"
        role="alert"
      >
        {leftWords(first, waitingCount, refusedCount)} Signing in as {person}{" "}
        deletes it.
      </p>
      <button
        className={MAIN}
        disabled={busy}
        onClick={() => {
          setBusy(true);
          onStay();
        }}
        type="button"
      >
        Stay with {first}
      </button>
      <button
        className={OTHER}
        disabled={busy}
        onClick={() => press(onGoOn)}
        type="button"
      >
        Go on as {person}
      </button>
    </section>
  );
}

/** Under a sign-in that failed: who is still signed in, and the way to sign them out. */
export function StillSignedIn({
  name,
  onSignOut,
  refused = NOTHING,
  waiting = NOTHING,
  waitingWords = "waiting to send",
}: {
  /** Null until it is known, or when the phone could not ask (no connection). */
  readonly name: string | null;
  readonly onSignOut: () => void;
  /** Work the server refused whose notice is still on the phone. */
  readonly refused?: ReadWaiting;
  readonly waiting?: ReadWaiting;
  readonly waitingWords?: string;
}) {
  const { busy, press, refusedCount, waitingCount } = useWaiting(
    waiting,
    refused
  );
  return (
    <section className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4">
      <div className="text-lg break-words" role="status">
        <p>
          The sign-in did not work. {name ?? "Somebody"} is still signed in on
          this phone.
        </p>
        {waitingCount + refusedCount > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {leftWords(
              name ?? "them",
              waitingCount,
              refusedCount,
              waitingWords
            )}{" "}
            Signing {name ?? "them"} out deletes it.
          </p>
        ) : null}
      </div>
      <button
        className={OTHER}
        disabled={busy}
        onClick={() => press(onSignOut)}
        type="button"
      >
        Sign {name ?? "them"} out
      </button>
    </section>
  );
}
