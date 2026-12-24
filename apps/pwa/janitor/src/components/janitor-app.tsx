"use client";

import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  cleanCallbackUrl,
  PENDING_KEY,
  readCallback,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useEffect, useRef, useState } from "react";
import { CleanerWork } from "@/components/cleaner-work";
import { MeTab } from "@/components/me-tab";
import { SignInScreen } from "@/components/sign-in-screen";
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
import { usePunchOutbox } from "@/lib/use-punch-outbox";
import { useWorkQueue } from "@/lib/use-work-queue";
import { clearQueuedWork } from "@/lib/work-queue";

type Tab = "today" | "reports" | "me";

/** What the one screen on the phone shows. Only one is ever on screen. */
type Screen =
  | { readonly name: "checking" }
  | { readonly name: "not-connected" }
  | {
      readonly name: "sign-in";
      readonly notice: string | null;
      readonly problem?: Problem | null;
    }
  | { readonly name: "resume-failed"; readonly problem: Problem }
  /** Somebody else signed in on this phone in another window. */
  | { readonly name: "replaced"; readonly person: Person }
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

/** Whether the address carries a sign-in return (`code` or `error`). */
function hasReturnParams(): boolean {
  const params = new URL(window.location.href).searchParams;
  return params.has("code") || params.has("error");
}

const ENDED_NOTICE: Record<EndReason, string> = {
  expired: "Your Janitor session has ended. Sign in again.",
  dropped: "You were signed out because the connection dropped. Sign in again.",
};

const TABS: readonly { readonly id: Tab; readonly label: string }[] = [
  { id: "today", label: "Today" },
  { id: "reports", label: "Reports" },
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
      setScreen({ name: "sign-in", notice: ENDED_NOTICE[reason] })
    );
    // Both windows hold the other person's session now. The first person's screens
    // close, and the work of the first person is not shown or sent from here.
    const stopReplaced = next.onReplaced((person) => {
      setTab("today");
      setScreen({ name: "replaced", person });
    });
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopEnded();
      stopReplaced();
      stopWatching();
    };
    // A return from auth.barrels.gd is read once, even where React runs this
    // effect twice. The address is cleaned inside readCallback, before any request.
    const handledBefore = returnHandled.current;
    const attempt = attemptStorage();
    // A pasted or stale `?code=` or `?error=` while signed in is ignored: the
    // session stays, the address is cleaned, the attempt (if any) is dropped.
    if (!handledBefore && next.hasSession() && hasReturnParams()) {
      returnHandled.current = true;
      window.history.replaceState(
        null,
        "",
        cleanCallbackUrl(window.location.href)
      );
      attempt?.removeItem(PENDING_KEY);
      void resume(next, setScreen);
      return stop;
    }
    const returned = handledBefore
      ? { kind: "none" as const }
      : readCallback(window.location.href, attempt ?? NO_STORAGE, (url) =>
          window.history.replaceState(null, "", url)
        );
    if (returned.kind !== "none") {
      returnHandled.current = true;
    }
    if (handledBefore) {
      return stop; // the first run is already working on this return
    }
    if (returned.kind === "code") {
      setScreen({ name: "checking" });
      void redeemSignIn(next, origin, env.AUTH_URL, returned).then(
        (outcome) => {
          if (outcome.ok) {
            setTab("today");
            setScreen({ name: "signed-in", person: outcome.value });
          } else {
            setScreen({
              name: "sign-in",
              notice: null,
              problem: outcome.problem,
            });
          }
        }
      );
    } else if (returned.kind === "invalid") {
      setScreen({ name: "sign-in", notice: NOT_FINISHED_NOTICE });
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

        {online ? null : (
          <p
            className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
            role="alert"
          >
            {signedIn
              ? "No connection. Your work is kept on this phone."
              : "No connection. Sign-in waits until the signal is back."}
          </p>
        )}

        {screen.name === "checking" ? (
          <p className="text-pwa-muted text-lg" role="status">
            Loading…
          </p>
        ) : null}

        {screen.name === "not-connected" ? (
          <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
            Janitor is not connected to its service, so it cannot sign you in
            yet.
          </p>
        ) : null}

        {screen.name === "sign-in" && session ? (
          <SignInScreen
            notice={screen.notice}
            onStart={beginSignIn}
            problem={screen.problem}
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

        {screen.name === "replaced" ? (
          <section className="flex flex-col gap-3">
            <p
              className="bg-pwa-surface rounded-xl p-4 text-lg break-words"
              role="alert"
            >
              {screen.person.fullName || screen.person.email} signed in on this
              phone. If that is not you, open Me and sign out first.
            </p>
            <button
              className="bg-pwa-accent text-pwa-on-accent min-h-14 rounded-xl px-5 text-lg font-semibold"
              onClick={() =>
                setScreen({ name: "signed-in", person: screen.person })
              }
              type="button"
            >
              Go on
            </button>
          </section>
        ) : null}

        {signedIn && session ? (
          <CleanerWork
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
            onSignOut={() => void signOut()}
            outbox={outbox}
            person={screen.person}
            session={session}
            waiting={waiting}
          />
        ) : null}
      </main>

      {signedIn && !wholeScreen ? (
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

type Setter = (screen: Screen) => void;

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
