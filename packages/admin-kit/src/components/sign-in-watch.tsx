"use client";

import { Button, buttonVariants } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useCallback, useEffect, useId, useRef, useState } from "react";
import type { LockAnswer } from "../lib/session-lock";
import {
  askSession,
  CHECK_SIGN_IN_EVENT,
  SIGN_IN_OPEN_EVENT,
} from "../lib/session-lock";
import type { NavUserSignOut } from "./nav-user";
import { NotYouForm, UnlockForm } from "./unlock-form";

const MINUTE = 60_000;
const LOCK_WARNING_MS = 5 * MINUTE;
const END_WARNING_MS = 10 * MINUTE;
const CHECK_EVERY_MS = 15_000;
/** Typing is reported at most this often, and sooner once the warning shows. */
const REPORT_EVERY_MS = 5 * MINUTE;
const REPORT_SOON_MS = 10_000;

const CLOCK = new Intl.DateTimeFormat("en-US", {
  hour: "numeric",
  minute: "2-digit",
});

type Cover = Extract<LockAnswer, { kind: "ended" | "locked" | "other" }>;

interface Watched {
  readonly cover: Cover | null;
  /** Times on this computer's clock; null until the first answer. */
  readonly endsAt: number | null;
  readonly locksAt: number | null;
  readonly now: number;
}

const UNKNOWN: Watched = { cover: null, endsAt: null, locksAt: null, now: 0 };

export interface SignInWatchProps {
  /** The account this page was opened for. */
  readonly account: string;
  /**
   * Cover the page when another account is signed in. Left out by an app whose pages
   * have their own check of the account (`PerAccount`).
   */
  readonly coverOthers?: boolean;
  readonly name: string;
  readonly signOut: NavUserSignOut;
}

/** Past the lock, with nobody at the page in the minutes before it. */
function wasLeft({ locksAt }: Watched, lastInput: number, now: number) {
  return (
    locksAt !== null && now >= locksAt && lastInput < locksAt - LOCK_WARNING_MS
  );
}

/** Covers the page before the server answers, and also when it cannot. */
const COVER_NOW: LockAnswer = {
  kind: "locked",
  passkey: false,
  password: true,
};

/** What the last answer makes of the page. */
function after(
  watched: Watched,
  answer: LockAnswer,
  coverOthers: boolean
): Watched {
  const now = Date.now();
  switch (answer.kind) {
    case "open":
      return {
        cover: null,
        endsAt: now + answer.endsInMs,
        locksAt: now + answer.locksInMs,
        now,
      };
    case "locked":
    case "ended":
      return { ...watched, cover: answer, now };
    case "other":
      // A covered page never opens for somebody else.
      return {
        ...watched,
        cover: coverOthers || watched.cover ? answer : null,
        now,
      };
    default:
      return { ...watched, now };
  }
}

function useWatch(account: string, coverOthers: boolean) {
  const [watched, setWatched] = useState(UNKNOWN);
  const latest = useRef(watched);
  const lastInput = useRef(0);
  const lastReport = useRef(0);

  const take = useCallback(
    (answer: LockAnswer) => {
      const before = latest.current;
      const next = after(before, answer, coverOthers);
      latest.current = next;
      setWatched(next);
      if (before.cover && !next.cover) {
        window.dispatchEvent(new Event(SIGN_IN_OPEN_EVENT));
      }
    },
    [coverOthers]
  );
  const ask = useCallback(
    async (active: boolean) => {
      take(await askSession(account, { active }));
    },
    [account, take]
  );

  useEffect(() => {
    const coverIfLeft = () => {
      const { cover } = latest.current;
      if (!cover && wasLeft(latest.current, lastInput.current, Date.now())) {
        take(COVER_NOW);
      }
    };
    const check = async () => {
      if (document.hidden) return;
      const { cover, endsAt, locksAt } = latest.current;
      const now = Date.now();
      const near =
        endsAt === null ||
        locksAt === null ||
        now >= endsAt - END_WARNING_MS ||
        now >= locksAt - LOCK_WARNING_MS;
      if (!(cover || near)) return;
      coverIfLeft();
      await ask(false);
    };
    const refused = (event: Event) => {
      event.preventDefault();
      ask(false);
    };
    // Somebody comes back to the page: it may be another person by now.
    const back = () => {
      if (document.hidden) return;
      coverIfLeft();
      ask(false);
    };
    const first = setTimeout(check, 0);
    const timer = setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", back);
    window.addEventListener("focus", back);
    window.addEventListener(CHECK_SIGN_IN_EVENT, refused);
    return () => {
      clearTimeout(first);
      clearInterval(timer);
      document.removeEventListener("visibilitychange", back);
      window.removeEventListener("focus", back);
      window.removeEventListener(CHECK_SIGN_IN_EVENT, refused);
    };
  }, [ask, take]);

  useEffect(() => {
    const act = () => {
      const { cover, locksAt } = latest.current;
      if (cover) return;
      const now = Date.now();
      if (wasLeft(latest.current, lastInput.current, now)) {
        // Somebody came back before the next check: this press must not act.
        take(COVER_NOW);
        ask(false);
        return;
      }
      lastInput.current = now;
      const soon = locksAt !== null && now >= locksAt - LOCK_WARNING_MS;
      if (now - lastReport.current < (soon ? REPORT_SOON_MS : REPORT_EVERY_MS))
        return;
      lastReport.current = now;
      ask(true);
    };
    const events = ["keydown", "pointerdown"] as const;
    for (const name of events) {
      document.addEventListener(name, act, { capture: true, passive: true });
    }
    return () => {
      for (const name of events) {
        document.removeEventListener(name, act, { capture: true });
      }
    };
  }, [ask, take]);

  return { ask, take, watched };
}

/** What is about to happen, or nothing. The end of the sign-in comes first. */
function warningOf({ endsAt, locksAt, now }: Watched) {
  if (endsAt !== null && now >= endsAt - END_WARNING_MS) {
    return {
      stay: false,
      text: `You need to sign in again at ${CLOCK.format(endsAt)}. Save your work before then.`,
    };
  }
  if (locksAt !== null && now >= locksAt - LOCK_WARNING_MS) {
    const minutes = Math.max(1, Math.round((locksAt - now) / MINUTE));
    return {
      stay: true,
      text: `This page locks in about ${minutes} ${minutes === 1 ? "minute" : "minutes"}, because nothing was done for a while. What you typed stays.`,
    };
  }
  return null;
}

const TITLES = {
  ended: "Sign in again",
  locked: "Locked",
  other: "Somebody else is signed in",
} as const;

/** Covers the whole page. A native modal: nothing behind it can be reached. */
function LockScreen({
  account,
  cover,
  name,
  onAnswer,
  signOut,
}: SignInWatchProps & {
  readonly cover: Cover;
  readonly onAnswer: (answer: LockAnswer) => void;
}) {
  const title = useId();
  const dialog = useRef<HTMLDialogElement>(null);
  useEffect(() => {
    dialog.current?.showModal();
  }, []);
  const canUnlock =
    cover.kind === "locked" && (cover.passkey || cover.password);
  return (
    <dialog
      aria-labelledby={title}
      // The width is forced: the shell's centred layout sets one on its children.
      className="bg-background text-foreground pointer-events-auto m-auto w-full max-w-sm! space-y-4 rounded-xl border p-6 backdrop:bg-(--background)"
      onCancel={(event) => event.preventDefault()}
      // A browser can close it on a second Escape all the same.
      onClose={() => dialog.current?.showModal()}
      ref={dialog}
    >
      <h2 className="text-xl font-semibold" id={title}>
        {TITLES[cover.kind]}
      </h2>
      {canUnlock ? (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {name}, this page is locked because nothing was done for a while.
            What you typed is still here.
          </p>
          <UnlockForm
            account={account}
            name={name}
            onAnswer={onAnswer}
            passkey={cover.passkey}
            password={cover.password}
            signOut={signOut}
          />
        </>
      ) : null}
      {canUnlock || cover.kind === "other" ? null : (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            {name}, your sign-in has ended. Sign in again in a new tab, then
            come back to this one. What you typed is still here.
          </p>
          <a
            className={cn(buttonVariants(), "min-h-11 w-full")}
            href={`/auth/start?${new URLSearchParams({ account })}`}
            rel="noopener"
            target="_blank"
          >
            Sign in again (opens a new tab)
          </a>
          <NotYouForm name={name} signOut={signOut} />
        </>
      )}
      {cover.kind === "other" ? (
        <>
          <p className="text-muted-foreground text-sm wrap-anywhere">
            This page was opened by {name}. Open it again to work as yourself.
            What {name} typed here is then gone, so ask {name} first.
          </p>
          <Button
            className="min-h-11 w-full"
            onClick={() => window.location.reload()}
            type="button"
          >
            Open it again
          </Button>
        </>
      ) : null}
    </dialog>
  );
}

/**
 * Watches the sign-in of a staff page (ADR-0086): counts typing and clicking as
 * activity, warns before the page locks or the sign-in ends, and covers the page once
 * it has. The page behind stays as it is, so unlocking gives back what was typed. The
 * server refuses every read and write while it is locked, whatever this shows.
 */
export function SignInWatch(props: SignInWatchProps) {
  const { ask, take, watched } = useWatch(
    props.account,
    props.coverOthers === true
  );
  if (watched.cover) {
    return <LockScreen {...props} cover={watched.cover} onAnswer={take} />;
  }
  const warning = warningOf(watched);
  if (!warning) return null;
  return (
    <div
      className="border-warning bg-warning/10 text-foreground flex flex-wrap items-center gap-x-4 gap-y-2 border-b px-4 py-2 text-sm lg:px-6"
      role="status"
    >
      <p>{warning.text}</p>
      {warning.stay ? (
        <Button
          className="min-h-9 pointer-coarse:min-h-11"
          onClick={() => ask(true)}
          type="button"
          variant="outline"
        >
          Stay signed in
        </Button>
      ) : null}
    </div>
  );
}
