// Which screen the person sees before the app itself, and how a sign-in, a resumed
// session and the answers to the shared-phone questions lead there (ADR-0086).

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import { leaveApp } from "@barrelsgd/pwa-kit/lib/back-step";
import { signInFinished } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Dispatch, SetStateAction } from "react";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type {
  BusSession,
  EndReason,
  Person,
  PersonChange,
  SignOutResult,
} from "@/lib/session";
import { browserSessionStorage } from "@/lib/session";
import { resumeSession, signedOutAddress } from "@/lib/sign-in";
import { settleSignIn, workOfOthers } from "@/lib/take-over";
import type { CountedJob } from "@/lib/work-queue";
import { countWaiting, deleteJobs } from "@/lib/work-queue";

/** Somebody whose session is on this phone; `person` is null when it cannot name them. */
export interface StillHere {
  /** After a sign-out that found somebody else, no sign-in failed. */
  readonly afterSignOut?: boolean;
  readonly ownerId: string | null;
  readonly person: Person | null;
}

/** Where the person stands with signing in. Only one is ever on screen. */
export type Gate =
  | { readonly name: "checking"; readonly sending?: boolean }
  | { readonly name: "not-connected" }
  /** `login` is held in memory until the question about the waiting work is answered. */
  | {
      readonly name: "ask";
      readonly before: Person | null;
      readonly login: SessionLoginResponse;
    }
  | {
      readonly name: "sign-in";
      readonly notice: string | null;
      readonly problem?: Problem | null;
      /** Set when a sign-in failed while somebody's session is on the phone. */
      readonly still?: StillHere;
    }
  | { readonly name: "resume-failed"; readonly message: string }
  /** Somebody else signed in on this phone in another window. */
  | { readonly name: "replaced"; readonly who: PersonChange }
  /** After "Stay": the browser is on its way to the signed-out page. */
  | { readonly name: "stayed"; readonly person: Person | null }
  /** `person` is null while the app was opened without signal. */
  | {
      readonly name: "signed-in";
      readonly ownerId: string;
      readonly person: Person | null;
    };

export type SetGate = Dispatch<SetStateAction<Gate>>;

const ENDED: Record<EndReason, string> = {
  dropped: "You were signed out because the connection dropped.",
  expired: "You have been signed out.",
};
const SIGN_IN_AGAIN = `${ENDED.expired} Sign in again.`;
const KEPT =
  "What was waiting is still on this phone. It goes out when the person who made it signs in again.";

/** The words after a session ended. Waiting work outlives it. */
export function endedNotice(reason: EndReason, owner: string | null): string {
  const waiting = owner === null ? 0 : countWaiting(owner);
  const what =
    waiting > 0
      ? ` What you did without signal (${waiting}) is still on this phone and goes out when you are back.`
      : "";
  return `${ENDED[reason]} Sign in again.${what}`;
}

/** Opens the app as whoever this window's session belongs to. */
function openApp(session: BusSession, setGate: SetGate): void {
  const ownerId = session.ownerId();
  setGate(
    ownerId === null
      ? { name: "sign-in", notice: SIGN_IN_AGAIN }
      : { name: "signed-in", ownerId, person: session.person() }
  );
}

/**
 * Opens the session kept on this phone. Without signal, or without an answer, the
 * app opens on that person's saved runs and times.
 */
export async function resume(
  session: BusSession,
  setGate: SetGate
): Promise<void> {
  const ownerId = session.ownerId();
  if (ownerId !== null && !navigator.onLine) {
    openApp(session, setGate);
    return;
  }
  setGate({ name: "checking" });
  const outcome = await resumeSession(session);
  if (outcome.ok) {
    // For anybody else `onReplaced` has asked first.
    if (ownerId === null || outcome.value.id === ownerId) {
      openApp(session, setGate);
    }
  } else if (outcome.problem.kind === "session-ended") {
    // `onEnded` has said why; only a session that is still held needs it.
    if (session.hasSession()) {
      setGate({ name: "sign-in", notice: SIGN_IN_AGAIN });
    }
  } else if (ownerId === null) {
    setGate({
      name: "resume-failed",
      message: problemMessage(outcome.problem),
    });
  } else {
    openApp(session, setGate);
  }
}

/** Opens the app as the person who just signed in, or asks about waiting work first. */
export async function settle(
  session: BusSession,
  login: SessionLoginResponse,
  setGate: SetGate
): Promise<void> {
  if (session.hasSession() && workOfOthers(login).length > 0) {
    setGate({ name: "checking", sending: true });
  }
  const settled = await settleSignIn(session, login);
  if (settled.kind === "ask") {
    setGate({ name: "ask", before: settled.before, login });
  } else {
    signInFinished(browserSessionStorage());
    openApp(session, setGate);
  }
}

/** The answer "go on": the work the question counted is deleted, and no other. */
export async function takeOver(
  session: BusSession,
  login: SessionLoginResponse,
  counted: readonly CountedJob[],
  setGate: SetGate
): Promise<void> {
  deleteJobs(counted);
  await session.takeOver(login);
  signInFinished(browserSessionStorage());
  openApp(session, setGate);
}

/**
 * The answer "stay": the new sign-in ends on the server and nothing else changes here.
 * That person is still signed in to Barrels in this browser, so it goes on to the page
 * that ends that with one tap, as after a sign-out. Whoever skips it is still asked
 * for a fresh sign-in next time (`discard`).
 */
export async function stay(
  session: BusSession,
  asked: Extract<Gate, { name: "ask" }>,
  setGate: SetGate,
  navigate: (url: string) => void
): Promise<void> {
  await session.discard(asked.login);
  signInFinished(browserSessionStorage());
  if (!session.hasSession()) {
    setGate({ name: "sign-in", notice: KEPT });
  } else if (navigator.onLine) {
    // No renewal now: leaving the page would lose its answer, and the session with it.
    setGate({ name: "stayed", person: asked.before });
  } else {
    openApp(session, setGate);
  }
  if (navigator.onLine) {
    leaveApp(signedOutAddress(env.AUTH_URL), navigate);
  }
}

/**
 * A sign-in that failed signs nobody out, so where a session is still on the phone
 * the screen says whose it is.
 */
export async function showFailedSignIn(
  session: BusSession,
  setGate: SetGate,
  why: { readonly notice: string | null; readonly problem?: Problem }
): Promise<void> {
  signInFinished(browserSessionStorage());
  const show = () =>
    setGate({
      name: "sign-in",
      ...why,
      ...(session.hasSession()
        ? { still: { ownerId: session.ownerId(), person: session.person() } }
        : {}),
    });
  show();
  if (session.hasSession()) {
    await resumeSession(session);
    show();
  }
}

/** The screen after a sign-out that signed nobody out: who is here, if anybody. */
export function stillHere(
  now: Gate,
  result: SignOutResult,
  session: BusSession
): Gate {
  // The end of a session and a new person in it have shown their own screen.
  return result === "somebody-else" && now.name === "sign-in"
    ? {
        name: "sign-in",
        notice: null,
        still: {
          afterSignOut: true,
          ownerId: session.ownerId(),
          person: session.person(),
        },
      }
    : now;
}
