import { useEffect, useState } from "react";

/*
 * Screens for a phone that several people use. One rule: a press deletes exactly
 * the work that was counted on the screen, per person, and nothing else. So each
 * press looks again, asks again when there is more, and hands the counted work to
 * the app, which deletes those pieces only.
 */

const BUTTON =
  "min-h-14 rounded-xl px-5 py-2 text-lg font-semibold break-words disabled:opacity-60";
const MAIN = `bg-pwa-accent text-pwa-on-accent ${BUTTON}`;
const OTHER = `border-pwa-muted border-2 ${BUTTON}`;

/** One piece of work on this phone that a press would delete. */
export interface CountedWork {
  readonly key: string;
  /** Whose it is, or null when this phone cannot say. */
  readonly name: string | null;
  /** The server did not accept it, and its owner has not dismissed the notice. */
  readonly refused?: boolean;
  /** What it is, when the screen's `waitingWords` do not fit, such as "not finished". */
  readonly words?: string;
}

/** What a press would delete now. */
export type ReadWork<T extends CountedWork> = () => readonly T[];

const idOf = (work: CountedWork) =>
  JSON.stringify([work.name, work.refused === true, work.key]);

/**
 * The counted work, and a press that acts on it only when there is no more by then.
 * `subscribe` tells of changes this window makes itself (a queue that sends).
 */
export function useCounted<T extends CountedWork>(
  read: ReadWork<T>,
  subscribe?: (listener: () => void) => () => void
) {
  const [shown, setShown] = useState(read);
  const [busy, setBusy] = useState(false);
  useEffect(() => {
    // A browser tells this window of what the others store.
    const again = () => setShown(read());
    window.addEventListener("storage", again);
    const stop = subscribe?.(again);
    return () => {
      window.removeEventListener("storage", again);
      stop?.();
    };
  }, [read, subscribe]);
  return {
    busy,
    async press(act: (counted: readonly T[]) => unknown): Promise<void> {
      const now = read();
      const seen = new Set(shown.map(idOf));
      if (!now.every((work) => seen.has(idOf(work)))) {
        setShown(now);
        return;
      }
      setBusy(true);
      try {
        await act(now);
      } finally {
        setBusy(false);
      }
    },
    shown,
  };
}

/** "2 waiting to send for Ann. 1 not accepted for Ann.", a sentence per person and kind. */
export function workWords(
  work: readonly CountedWork[],
  waitingWords = "waiting to send"
): string {
  const counts = new Map<string, number>();
  for (const { name, refused, words: own } of work) {
    const what = refused ? "not accepted" : (own ?? waitingWords);
    const whose =
      name === null ? ", this phone cannot say for whom" : ` for ${name}`;
    const words = `${what}${whose}.`;
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  return [...counts].map(([words, count]) => `${count} ${words}`).join(" ");
}

/**
 * Somebody signed in while work of other people is still on the phone. Nothing is
 * deleted before the answer.
 */
export function WaitingWorkQuestion<T extends CountedWork>({
  before,
  onGoOn,
  onStay,
  person,
  work,
}: {
  /** The person signed in until now; null when nobody is, or the phone cannot say who. */
  readonly before: string | null;
  readonly onGoOn: (counted: readonly T[]) => unknown;
  readonly onStay: () => unknown;
  readonly person: string;
  readonly work: ReadWork<T>;
}) {
  const { busy, press, shown } = useCounted(work);
  const [staying, setStaying] = useState(false);
  return (
    <section className="flex flex-col gap-3">
      <p
        className="bg-pwa-surface rounded-xl p-4 text-lg font-semibold break-words"
        role="alert"
      >
        {shown.length > 0
          ? `${workWords(shown)} Signing in as ${person} deletes it.`
          : `Nothing waits on this phone any more. Go on as ${person}?`}
      </p>
      <button
        className={MAIN}
        disabled={busy || staying}
        onClick={() => {
          setStaying(true);
          onStay();
        }}
        type="button"
      >
        {before === null
          ? `Keep it, do not sign in as ${person}`
          : `Stay with ${before}`}
      </button>
      <button
        className={OTHER}
        disabled={busy || staying}
        onClick={() => void press(onGoOn)}
        type="button"
      >
        Go on as {person}
      </button>
    </section>
  );
}

const nothing = () => [];

/** Under a sign-in that failed: who is still signed in, and the way to sign them out. */
export function StillSignedIn<T extends CountedWork>({
  failed = true,
  name,
  onSignOut,
  waitingWords,
  work = nothing,
}: {
  /** False when this screen follows a sign-out that found somebody else signed in. */
  readonly failed?: boolean;
  /** Null until it is known, or when the phone could not ask (no connection). */
  readonly name: string | null;
  readonly onSignOut: (counted: readonly T[]) => unknown;
  readonly waitingWords?: string;
  readonly work?: ReadWork<T>;
}) {
  const { busy, press, shown } = useCounted(work);
  return (
    <section className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4">
      <div className="text-lg break-words" role="status">
        <p>
          {failed
            ? `The sign-in did not work. ${name ?? "Somebody"} is still signed in on this phone.`
            : `Nobody was signed out. ${name ?? "Somebody"} is signed in on this phone.`}
        </p>
        {shown.length > 0 ? (
          <p className="text-pwa-bad font-semibold">
            {workWords(shown, waitingWords)} Signing {name ?? "them"} out
            deletes it.
          </p>
        ) : null}
      </div>
      <button
        className={OTHER}
        disabled={busy}
        onClick={() => void press(onSignOut)}
        type="button"
      >
        Sign {name ?? "them"} out
      </button>
    </section>
  );
}

/** Before a sign-out that deletes something: what, and the way back. */
export function SignOutQuestion<T extends CountedWork>({
  onSignOut,
  onStay,
  waitingWords,
  work,
}: {
  readonly onSignOut: (counted: readonly T[]) => unknown;
  readonly onStay: () => void;
  readonly waitingWords?: string;
  readonly work: ReadWork<T>;
}) {
  const { busy, press, shown } = useCounted(work);
  return (
    <section className="bg-pwa-surface flex flex-col gap-3 rounded-xl p-4">
      <p
        className="text-pwa-bad text-lg font-semibold break-words"
        role="alert"
      >
        {shown.length > 0
          ? `${workWords(shown, waitingWords)} Signing out deletes it.`
          : "Sign out of this phone?"}
      </p>
      <button className={MAIN} disabled={busy} onClick={onStay} type="button">
        Stay signed in
      </button>
      <button
        className={OTHER}
        disabled={busy}
        onClick={() => void press(onSignOut)}
        type="button"
      >
        Sign out and delete it
      </button>
    </section>
  );
}
