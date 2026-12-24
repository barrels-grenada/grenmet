"use client";

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import {
  StillSignedIn,
  WaitingWorkQuestion,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  readCallback,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import { MeTab } from "@/components/me-tab";
import { SignInScreen } from "@/components/sign-in-screen";
import { TodayTab } from "@/components/today-tab";
import { useJobs } from "@/components/waiting-work";
import { env } from "@/env";
import {
  JANITOR_APP,
  redeemSignIn,
  resumeSession,
  returnAddress,
} from "@/lib/janitor-api";
import { dropPendingLabel } from "@/lib/pending-label";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { EndReason, Person } from "@/lib/session";
import {
  browserLocalStorage,
  browserSessionStorage,
  JanitorSession,
} from "@/lib/session";
import { settleSignIn, workBefore } from "@/lib/take-over";
import { usePunchOutbox } from "@/lib/use-punch-outbox";
import { useWorkQueue } from "@/lib/use-work-queue";
import { clearQueuedWork, jobKeys } from "@/lib/work-queue";

type Tab = "today" | "me";

/** What the one screen on the phone shows. Only one is ever on screen. */
type Screen =
  | { readonly name: "checking"; readonly sending?: boolean }
  /** `login` is held in memory until the question about the waiting work is answered. */
  | {
      readonly name: "ask";
      readonly before: Person | null;
      readonly login: SessionLoginResponse;
    }
  | { readonly name: "not-connected" }
  | {
      readonly name: "sign-in";
      readonly notice: string | null;
      readonly problem?: Problem | null;
      /** Set when a sign-in failed while this person's session is on the phone. */
      readonly still?: { readonly person: Person | null };
    }
  | { readonly name: "resume-failed"; readonly problem: Problem }
  | { readonly name: "signed-in"; readonly person: Person };

const NOT_FINISHED_NOTICE = "That sign-in did not finish. Try again.";

/** This tab's sessionStorage (the sign-in attempt lives only for the round trip). */
function attemptStorage(): PendingStorage | null {
  return browserSessionStorage();
}

/** auth.barrels.gd's "you signed out" page for a phone app (`device=1`). */
export function signedOutAddress(authUrl: string): string {
  const url = new URL("/signed-out", authUrl);
  url.searchParams.set("app", JANITOR_APP);
  url.searchParams.set("device", "1");
  return url.toString();
}

/** A storage that holds nothing: a return is still read and its address cleaned. */
const NO_STORAGE: PendingStorage = {
  getItem: () => null,
  removeItem: () => undefined,
  setItem: () => undefined,
};

const ENDED_NOTICE: Record<EndReason, string> = {
  expired: "Your Janitor session has ended. Sign in again.",
  dropped: "You were signed out because the connection dropped. Sign in again.",
};

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: "today", label: "Today" },
  { id: "me", label: "Me" },
];

/** True while the device reports no network. A banner, never a blocker. */
function useOnline(): boolean {
  const [online, setOnline] = useState(true);
  useEffect(() => {
    setOnline(navigator.onLine);
    const up = () => setOnline(true);
    const down = () => setOnline(false);
    window.addEventListener("online", up);
    window.addEventListener("offline", down);
    return () => {
      window.removeEventListener("online", up);
      window.removeEventListener("offline", down);
    };
  }, []);
  return online;
}

/**
 * Janitor: sign in at auth.barrels.gd (ADR-0086), then the Today and Me tabs. The
 * session token is kept in localStorage (the server ends it); the access token
 * stays in memory. The sign-in attempt (verifier and state) lives in
 * sessionStorage for the round trip only. Nothing goes in IndexedDB except the
 * queued work and photos (docs/design/janitor.md).
 */
export function JanitorApp({
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly navigate?: (url: string) => void;
}) {
  // The same placeholder on the server and the first browser paint; the session
  // is read only after mount.
  const [screen, setScreen] = useState<Screen>({ name: "checking" });
  const [session, setSession] = useState<JanitorSession | null>(null);
  const [tab, setTab] = useState<Tab>("today");
  const [signingOut, setSigningOut] = useState(false);
  const online = useOnline();
  const returnHandled = useRef(false);
  const sessionRef = useRef<JanitorSession | null>(null);
  const personId = screen.name === "signed-in" ? screen.person.id : null;
  const outbox = usePunchOutbox(session, personId);
  const workQueue = useWorkQueue(session, personId);
  const waiting = useJobs(workQueue).filter(
    (job) => job.status === "pending"
  ).length;

  useEffect(() => {
    const origin = env.API_URL;
    if (origin === null) {
      setScreen({ name: "not-connected" });
      return;
    }
    // One session per mount: React runs this effect twice in development, and a
    // second session would refresh the same token at once, which the server
    // treats as a replay and ends (#3047).
    sessionRef.current ??= new JanitorSession({
      origin,
      storage: browserLocalStorage(),
    });
    const next = sessionRef.current;
    setSession(next);
    const stopEnded = next.onEnded((reason) =>
      // A sign-in that is held goes on without the session that ended.
      setScreen((now) =>
        now.name === "ask"
          ? now
          : { name: "sign-in", notice: ENDED_NOTICE[reason] }
      )
    );
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopEnded();
      stopWatching();
    };
    // A return from auth.barrels.gd is read once, even where React runs this
    // effect twice. The address is cleaned inside readCallback, before any request.
    // With a session stored, only a return this window started counts.
    const handledBefore = returnHandled.current;
    const attempt = attemptStorage();
    const returned = handledBefore
      ? { kind: "none" as const }
      : readCallback(
          window.location.href,
          attempt ?? NO_STORAGE,
          (url) => window.history.replaceState(null, "", url),
          next.hasSession()
        );
    if (returned.kind !== "none") {
      returnHandled.current = true;
    }
    if (handledBefore) {
      return stop; // the first run is already working on this return
    }
    if (returned.kind === "code") {
      setScreen({ name: "checking" });
      void redeemSignIn(origin, env.AUTH_URL, returned).then((outcome) =>
        outcome.ok
          ? settle(next, outcome.value, setScreen)
          : showFailedSignIn(next, setScreen, {
              notice: null,
              problem: outcome.problem,
            })
      );
    } else if (returned.kind === "invalid") {
      void showFailedSignIn(next, setScreen, { notice: NOT_FINISHED_NOTICE });
    } else if (next.hasSession()) {
      void resume(next, setScreen);
    } else {
      setScreen({ name: "sign-in", notice: null });
    }
    return stop;
  }, []);

  async function beginSignIn() {
    const attempt = attemptStorage();
    if (!attempt) {
      throw new Error("No storage for the sign-in attempt");
    }
    await startSignIn(
      {
        app: JANITOR_APP,
        authUrl: env.AUTH_URL,
        freshCredential: session?.needsFreshCredential() ?? false,
        redirectUri: returnAddress(),
      },
      attempt,
      navigate
    );
  }

  async function signOut() {
    setSigningOut(true);
    workQueue?.clear();
    clearQueuedWork();
    dropPendingLabel();
    if (session) {
      await session.signOut();
    }
    setSigningOut(false);
    setTab("today");
    // Online, go on to auth.barrels.gd, which offers to end this browser's Barrels
    // account session too (ADR-0086): otherwise the next person on a shared phone
    // would still find the account signed in. Offline, the fresh-credential flag
    // set by `signOut` makes the next sign-in ask for one.
    // The screen leaves the signed-in view first, so a Back from the next page
    // (page cache) cannot show the last cleaner's name or areas to the next person.
    setScreen({ name: "sign-in", notice: null });
    if (navigator.onLine) {
      navigate(signedOutAddress(env.AUTH_URL));
    }
  }

  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
      <main className="pwa-screen flex flex-1 flex-col gap-5 px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-6">
        <header>
          <h1 className="text-lg font-semibold">Janitor</h1>
        </header>

        {online ? null : (
          <p
            className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
            role="alert"
          >
            No connection. Sign-in waits until the signal is back.
          </p>
        )}

        {screen.name === "checking" ? (
          <p className="text-pwa-muted text-lg" role="status">
            {screen.sending
              ? "Sending the work that still waits on this phone…"
              : "Loading…"}
          </p>
        ) : null}

        {screen.name === "not-connected" ? (
          <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
            Janitor is not connected to its service, so it cannot sign you in
            yet.
          </p>
        ) : null}

        {screen.name === "ask" && session ? (
          <WaitingWorkQuestion
            before={screen.before && nameOf(screen.before)}
            onGoOn={() => void takeOver(session, screen.login, setScreen)}
            onStay={() => void stay(session, screen.login, setScreen)}
            person={screen.login.user.full_name || screen.login.user.email}
            refused={() => workBefore(screen.before, screen.login, "rejected")}
            waiting={() => workBefore(screen.before, screen.login, "pending")}
          />
        ) : null}

        {screen.name === "sign-in" && session ? (
          <SignInArea
            onSignOut={() => void signOut()}
            onStart={beginSignIn}
            screen={screen}
          />
        ) : null}

        {screen.name === "resume-failed" && session ? (
          <section className="flex flex-col gap-3">
            <p
              className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
              role="alert"
            >
              {problemMessage(screen.problem)}
            </p>
            <button
              className="bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold"
              onClick={() => void resume(session, setScreen)}
              type="button"
            >
              Try again
            </button>
          </section>
        ) : null}

        {screen.name === "signed-in" && session && tab === "today" ? (
          <TodayTab ownerId={personId} queue={workQueue} session={session} />
        ) : null}
        {screen.name === "signed-in" && session && outbox && tab === "me" ? (
          <MeTab
            busy={signingOut}
            onSignOut={() => void signOut()}
            outbox={outbox}
            person={screen.person}
            session={session}
            waiting={waiting}
          />
        ) : null}
      </main>

      {screen.name === "signed-in" ? (
        <nav
          aria-label="Janitor"
          className="border-pwa-rule bg-pwa-background sticky bottom-0 grid grid-cols-2 border-t-2 pb-[env(safe-area-inset-bottom)]"
        >
          {TABS.map((item) => (
            <button
              aria-current={tab === item.id ? "page" : undefined}
              className={`min-h-14 text-lg font-semibold ${
                tab === item.id
                  ? "text-pwa-accent underline decoration-2 underline-offset-8"
                  : "text-pwa-muted"
              }`}
              key={item.id}
              onClick={() => setTab(item.id)}
              type="button"
            >
              {item.label}
            </button>
          ))}
        </nav>
      ) : null}
    </div>
  );
}

/** The sign-in screen, and after a failed sign-in whose session is still here. */
function SignInArea({
  onSignOut,
  onStart,
  screen,
}: {
  readonly onSignOut: () => void;
  readonly onStart: () => Promise<void>;
  readonly screen: Extract<Screen, { name: "sign-in" }>;
}) {
  const { notice, problem, still } = screen;
  const id = still?.person?.id;
  const whose = (owner: string) => id === undefined || owner === id;
  return (
    <>
      {still ? (
        <StillSignedIn
          key={id}
          name={still.person && nameOf(still.person)}
          onSignOut={onSignOut}
          refused={() => jobKeys(whose, "rejected")}
          waiting={() => jobKeys(whose, "pending")}
        />
      ) : null}
      <SignInScreen notice={notice} onStart={onStart} problem={problem} />
    </>
  );
}

type Setter = Dispatch<SetStateAction<Screen>>;

const nameOf = (person: Person) => person.fullName || person.email;

/** Opens the app as the person who just signed in, or asks about waiting work first. */
async function settle(
  session: JanitorSession,
  login: SessionLoginResponse,
  setScreen: Setter
): Promise<void> {
  if (session.hasSession() && workBefore(null, login, "pending").length > 0) {
    setScreen({ name: "checking", sending: true });
  }
  const settled = await settleSignIn(session, login);
  if (settled.kind === "ask") {
    setScreen({ name: "ask", before: settled.before, login });
  } else {
    openAs(session, setScreen);
  }
}

/** The answer "go on": the last person's waiting work is deleted with the new screen. */
async function takeOver(
  session: JanitorSession,
  login: SessionLoginResponse,
  setScreen: Setter
): Promise<void> {
  await session.takeOver(login);
  openAs(session, setScreen);
}

/** The answer "stay": the new sign-in ends on the server and nothing else changes. */
async function stay(
  session: JanitorSession,
  login: SessionLoginResponse,
  setScreen: Setter
): Promise<void> {
  await session.discard(login);
  if (session.hasSession()) {
    await resume(session, setScreen);
  } else {
    setScreen({ name: "sign-in", notice: ENDED_NOTICE.expired });
  }
}

function openAs(session: JanitorSession, setScreen: Setter): void {
  const person = session.person();
  setScreen(
    person
      ? { name: "signed-in", person }
      : { name: "sign-in", notice: ENDED_NOTICE.expired }
  );
}

/**
 * A sign-in that failed signs nobody out, so where a session is still on the phone
 * the screen says whose it is.
 */
async function showFailedSignIn(
  session: JanitorSession,
  setScreen: Setter,
  why: { readonly notice: string | null; readonly problem?: Problem }
): Promise<void> {
  if (session.hasSession()) {
    setScreen({ name: "sign-in", ...why, still: { person: null } });
    await resumeSession(session);
    if (session.hasSession()) {
      const person = session.person();
      setScreen({ name: "sign-in", ...why, still: { person } });
      return;
    }
  }
  setScreen({ name: "sign-in", ...why });
}

/**
 * Turns the session token kept in this tab into a signed-in person. A refused
 * session returns to sign-in; any other failure offers a retry.
 */
async function resume(session: JanitorSession, setScreen: Setter) {
  setScreen({ name: "checking" });
  const outcome = await resumeSession(session);
  if (outcome.ok) {
    setScreen({ name: "signed-in", person: outcome.value });
    return;
  }
  if (outcome.problem.kind === "session-ended") {
    // A refused session has already been cleared, and its end listener has shown
    // sign-in with the right reason; only a session that is still held needs it.
    if (session.hasSession()) {
      setScreen({ name: "sign-in", notice: ENDED_NOTICE.expired });
    }
    return;
  }
  setScreen({ name: "resume-failed", problem: outcome.problem });
}
