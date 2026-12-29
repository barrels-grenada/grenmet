"use client";

import type { SessionLoginResponse } from "@barrelsgd/api-client";
import { NoConnection } from "@barrelsgd/pwa-kit/components/no-connection";
import {
  StillSignedIn,
  WaitingWorkQuestion,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import { leaveApp, useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  readSignIn,
  signInFinished,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import type { Dispatch, SetStateAction } from "react";
import { useEffect, useRef, useState } from "react";
import { CleanerWork } from "@/components/cleaner-work";
import { DroppedNotice, useDropped } from "@/components/dropped-work";
import { MeTab } from "@/components/me-tab";
import { ReplacedScreen } from "@/components/replaced-screen";
import { SignInScreen } from "@/components/sign-in-screen";
import { env } from "@/env";
import { countedFor } from "@/lib/counted";
import {
  JANITOR_APP,
  redeemSignIn,
  resumeSession,
  returnAddress,
} from "@/lib/janitor-api";
import { dropPendingLabel } from "@/lib/pending-label";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { EndReason, Person, SignOutResult } from "@/lib/session";
import {
  browserLocalStorage,
  browserSessionStorage,
  JanitorSession,
} from "@/lib/session";
import { settleSignIn, workOfOthers } from "@/lib/take-over";
import { clearPunchesOf, usePunchOutbox } from "@/lib/use-punch-outbox";
import { useWorkQueue } from "@/lib/use-work-queue";
import type { CountedJob } from "@/lib/work-queue";
import { deleteJobs } from "@/lib/work-queue";

type Tab = "today" | "reports" | "me";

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
      readonly still?: {
        /** After a sign-out that found somebody else, no sign-in failed. */
        readonly afterSignOut?: boolean;
        readonly person: Person | null;
      };
    }
  | { readonly name: "resume-failed"; readonly problem: Problem }
  /** Somebody else signed in on this phone in another window. */
  | {
      readonly name: "replaced";
      readonly before: Person;
      readonly person: Person;
    }
  /** After "Stay": the browser is on its way to the signed-out page. */
  | { readonly name: "stayed"; readonly person: Person | null }
  | { readonly name: "signed-in"; readonly person: Person };

const NOT_FINISHED_NOTICE = "That sign-in did not finish. Try again.";
const NOT_CHECKED_NOTICE =
  "No answer, so this phone cannot check who is signed in. Nobody was signed out. Try again when the signal is back.";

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
  { id: "reports", label: "Reports" },
  { id: "me", label: "Me" },
];

/**
 * Janitor: sign in at auth.barrels.gd (ADR-0086), then the Today, Reports and Me tabs. The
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
  // The camera, the area being cleaned and a report take the whole phone.
  const [wholeScreen, setWholeScreen] = useState(false);
  const [signingOut, setSigningOut] = useState(false);
  const [notSignedOut, setNotSignedOut] = useState(false);
  const online = useOnline();
  const returnHandled = useRef(false);
  const sessionRef = useRef<JanitorSession | null>(null);
  const personId = screen.name === "signed-in" ? screen.person.id : null;
  const outbox = usePunchOutbox(session, personId);
  const dropped = useDropped(personId);
  const workQueue = useWorkQueue(session, personId);
  useBackStep(isAway(personId, tab), () => setTab("today"));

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
    // Both windows hold the other person's session now. The first person's screens
    // close, and the work of the first person is not shown or sent from here.
    const stopReplaced = next.onReplaced((person, before) => {
      // A label the first person opened must not start the other one's visit.
      dropPendingLabel();
      setTab("today");
      setScreen({ name: "replaced", before, person });
    });
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopEnded();
      stopReplaced();
      stopWatching();
    };
    // A return from auth.barrels.gd is read once, even where React runs this
    // effect twice. The address is cleaned inside readCallback, before any request.
    // With a session stored, only a return this window started counts. A window
    // reloaded while it finished one says so (`readSignIn`).
    const handledBefore = returnHandled.current;
    const attempt = attemptStorage();
    const returned = handledBefore
      ? { kind: "none" as const }
      : readSignIn(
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
      void redeemSignIn(origin, env.AUTH_URL, returned).then((outcome) => {
        if (outcome.ok) {
          return settle(next, outcome.value, setScreen);
        }
        signInFinished(attempt);
        return showFailedSignIn(next, setScreen, {
          notice: null,
          problem: outcome.problem,
        });
      });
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
      (url) => leaveApp(url, navigate)
    );
  }

  /**
   * Signs `leaving` out and deletes the work the screen counted, nothing else. When
   * somebody else is signed in by now it does neither, and says who that is.
   */
  async function signOut(
    leaving: Person | null,
    counted: readonly CountedJob[]
  ) {
    if (!session) {
      return;
    }
    setSigningOut(true);
    setNotSignedOut(false);
    const result = await session.signOut(leaving?.id ?? null, () => {
      workQueue?.close();
      deleteJobs(counted);
      outbox?.clear();
      if (leaving) {
        clearPunchesOf(leaving.id);
      }
      dropPendingLabel();
    });
    setSigningOut(false);
    if (result !== "signed-out") {
      setNotSignedOut(result === "not-checked");
      setScreen((now) => stillHere(now, result, session.person()));
      return;
    }
    setTab("today");
    // Online, go on to auth.barrels.gd, which offers to end this browser's Barrels
    // account session too (ADR-0086): otherwise the next person on a shared phone
    // would still find the account signed in. Offline, the fresh-credential flag
    // set by `signOut` makes the next sign-in ask for one.
    // The screen leaves the signed-in view first, so a Back from the next page
    // (page cache) cannot show the last cleaner's name or areas to the next person.
    setScreen({ name: "sign-in", notice: null });
    if (navigator.onLine) {
      leaveApp(signedOutAddress(env.AUTH_URL), navigate);
    }
  }

  const signedIn = screen.name === "signed-in";
  return (
    <div className="mx-auto flex min-h-dvh w-full max-w-xl flex-col">
      <main
        className={`pwa-screen flex flex-1 flex-col gap-5 px-4 ${
          signedIn
            ? "pt-[max(0.75rem,env(safe-area-inset-top))]"
            : "pt-[max(1.5rem,env(safe-area-inset-top))] pb-6"
        }`}
      >
        <header className={signedIn ? "sr-only" : undefined}>
          <h1 className="text-lg font-semibold">Janitor</h1>
        </header>

        <Alerts notSignedOut={notSignedOut} online={online} screen={screen} />

        <PlainMessage screen={screen} />

        <DroppedNotice personId={personId} works={dropped} />

        {screen.name === "ask" && session ? (
          <WaitingWorkQuestion
            before={screen.before && nameOf(screen.before)}
            onGoOn={(counted: readonly CountedJob[]) =>
              takeOver(session, screen.login, counted, setScreen)
            }
            onStay={() => stay(session, screen, setScreen, navigate)}
            person={screen.login.user.full_name || screen.login.user.email}
            work={() =>
              countedFor(
                (owner) => owner !== screen.login.user.id,
                [screen.before]
              )
            }
          />
        ) : null}

        {screen.name === "sign-in" && session ? (
          <SignInArea
            onSignOut={(counted) =>
              signOut(screen.still?.person ?? null, counted)
            }
            onStart={beginSignIn}
            screen={screen}
          />
        ) : null}

        {screen.name === "stayed" && session ? (
          <StayedScreen
            onGoOn={() => void resume(session, setScreen)}
            person={screen.person}
          />
        ) : null}

        {screen.name === "resume-failed" && session ? (
          <ResumeFailed
            onRetry={() => resume(session, setScreen)}
            problem={screen.problem}
          />
        ) : null}

        {screen.name === "replaced" ? (
          <ReplacedScreen
            before={screen.before}
            busy={signingOut}
            onGoOn={(counted) => {
              deleteJobs(counted);
              setScreen({ name: "signed-in", person: screen.person });
            }}
            onSignOut={(counted) => signOut(screen.person, counted)}
            person={screen.person}
          />
        ) : null}

        {signedIn && session ? (
          <CleanerWork
            dropped={dropped}
            onWholeScreen={setWholeScreen}
            ownerId={personId}
            queue={workQueue}
            session={session}
            tab={tab}
          />
        ) : null}
        {screen.name === "signed-in" && session && outbox && tab === "me" ? (
          <MeTab
            busy={signingOut}
            onSignOut={(counted) => signOut(screen.person, counted)}
            outbox={outbox}
            person={screen.person}
            queue={workQueue}
            session={session}
          />
        ) : null}
      </main>

      {signedIn && !wholeScreen ? <TabBar onTab={setTab} tab={tab} /> : null}
    </div>
  );
}

/** Signed in, and not on the first tab: Back goes there before it leaves the app. */
const isAway = (personId: string | null, tab: Tab) =>
  personId !== null && tab !== "today";

function TabBar({
  onTab,
  tab,
}: {
  readonly onTab: (tab: Tab) => void;
  readonly tab: Tab;
}) {
  return (
    <nav
      aria-label="Janitor"
      className="border-pwa-rule bg-pwa-background sticky bottom-0 grid grid-cols-3 border-t-2 pb-[env(safe-area-inset-bottom)]"
    >
      {TABS.map((item) => (
        <button
          aria-current={tab === item.id ? "page" : undefined}
          className={`min-h-14 border-t-4 text-lg font-semibold active:opacity-80 ${
            tab === item.id
              ? "text-pwa-accent border-current"
              : "text-pwa-muted border-transparent"
          }`}
          key={item.id}
          onClick={() => onTab(item.id)}
          type="button"
        >
          {item.label}
        </button>
      ))}
    </nav>
  );
}

/** The session is still here, but nobody could say whose it is. */
function ResumeFailed({
  onRetry,
  problem,
}: {
  readonly onRetry: () => unknown;
  readonly problem: Problem;
}) {
  if (problem.kind === "no-signal") {
    return (
      <NoConnection
        app="Janitor"
        kept={countedFor(() => true, []).length > 0}
        onRetry={onRetry}
      />
    );
  }
  return (
    <section className="flex flex-col gap-3">
      <p
        className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg"
        role="alert"
      >
        {problemMessage(problem)}
      </p>
      <button
        className="bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold"
        onClick={() => void onRetry()}
        type="button"
      >
        Try again
      </button>
    </section>
  );
}

/** The screens that only say something. */
function PlainMessage({ screen }: { readonly screen: Screen }) {
  if (screen.name === "checking") {
    return (
      <p className="text-pwa-muted text-lg" role="status">
        {screen.sending
          ? "Sending the work that still waits on this phone…"
          : "Loading…"}
      </p>
    );
  }
  if (screen.name === "not-connected") {
    return (
      <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
        Janitor is not connected to its service, so it cannot sign you in yet.
      </p>
    );
  }
  return null;
}

/** Seen when the person comes back from the signed-out page, or it did not open. */
function StayedScreen(props: {
  readonly onGoOn: () => void;
  readonly person: Person | null;
}) {
  const name = props.person && nameOf(props.person);
  return (
    <section className="flex flex-col gap-3">
      <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
        {name ?? "The person before you"} is still signed in on this phone.
      </p>
      <button
        className="bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold break-words"
        onClick={props.onGoOn}
        type="button"
      >
        {name ? `Go on as ${name}` : "Go on"}
      </button>
    </section>
  );
}

/** What is wrong now, above whatever screen is open. */
function Alerts(props: {
  readonly notSignedOut: boolean;
  readonly online: boolean;
  readonly screen: Screen;
}) {
  const words: string[] = [];
  // A failed start says so itself, on the whole screen.
  if (!props.online && props.screen.name !== "resume-failed") {
    words.push(
      props.screen.name === "signed-in"
        ? "No connection. Your work is kept on this phone."
        : "No connection. Sign-in waits until the signal is back."
    );
  }
  if (props.notSignedOut) {
    words.push(NOT_CHECKED_NOTICE);
  }
  return words.map((text) => (
    <p
      className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
      key={text}
      role="alert"
    >
      {text}
    </p>
  ));
}

/** The sign-in screen, and after a failed sign-in whose session is still here. */
function SignInArea({
  onSignOut,
  onStart,
  screen,
}: {
  readonly onSignOut: (counted: readonly CountedJob[]) => unknown;
  readonly onStart: () => Promise<void>;
  readonly screen: Extract<Screen, { name: "sign-in" }>;
}) {
  const { notice, problem, still } = screen;
  const person = still?.person ?? null;
  return (
    <>
      {still ? (
        <StillSignedIn
          failed={!still.afterSignOut}
          key={person?.id}
          name={person && nameOf(person)}
          onSignOut={onSignOut}
          work={() =>
            countedFor(
              (owner) => person === null || owner === person.id,
              [person]
            )
          }
        />
      ) : null}
      <SignInScreen notice={notice} onStart={onStart} problem={problem} />
    </>
  );
}

type Setter = Dispatch<SetStateAction<Screen>>;

/** The screen after a sign-out that signed nobody out: who is here, if anybody. */
function stillHere(
  now: Screen,
  result: SignOutResult,
  person: Person | null
): Screen {
  // The end of a session and a new person in it have shown their own screen.
  return result === "somebody-else" && now.name === "sign-in"
    ? { name: "sign-in", notice: null, still: { afterSignOut: true, person } }
    : now;
}

const nameOf = (person: Person) => person.fullName || person.email;

/** Opens the app as the person who just signed in, or asks about waiting work first. */
async function settle(
  session: JanitorSession,
  login: SessionLoginResponse,
  setScreen: Setter
): Promise<void> {
  if (session.hasSession() && workOfOthers(login).length > 0) {
    setScreen({ name: "checking", sending: true });
  }
  const settled = await settleSignIn(session, login);
  if (settled.kind === "ask") {
    setScreen({ name: "ask", before: settled.before, login });
  } else {
    signInFinished(attemptStorage());
    openAs(session, setScreen);
  }
}

/** The answer "go on": the work the question counted is deleted, and no other. */
async function takeOver(
  session: JanitorSession,
  login: SessionLoginResponse,
  counted: readonly CountedJob[],
  setScreen: Setter
): Promise<void> {
  deleteJobs(counted);
  await session.takeOver(login);
  signInFinished(attemptStorage());
  openAs(session, setScreen);
}

/**
 * The answer "stay": the new sign-in ends on the server and nothing else changes here.
 * That person is still signed in to Barrels in this browser, so it goes on to the page
 * that ends that with one tap, as after a sign-out. Whoever skips it is still asked
 * for a fresh sign-in next time (`discard`).
 */
async function stay(
  session: JanitorSession,
  asked: Extract<Screen, { name: "ask" }>,
  setScreen: Setter,
  navigate: (url: string) => void
): Promise<void> {
  // A label opened for that sign-in must not start a visit of the first person.
  dropPendingLabel();
  await session.discard(asked.login);
  signInFinished(attemptStorage());
  if (navigator.onLine) {
    // No renewal now: leaving the page would lose its answer, and the session with it.
    setScreen(
      session.hasSession()
        ? { name: "stayed", person: asked.before }
        : { name: "sign-in", notice: ENDED_NOTICE.expired }
    );
    leaveApp(signedOutAddress(env.AUTH_URL), navigate);
  } else if (session.hasSession()) {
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
    // A label opened for that sign-in must not start a visit of the person still here.
    dropPendingLabel();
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
