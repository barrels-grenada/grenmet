"use client";

import { useEffect, useState } from "react";
import { MeTab } from "@/components/me-tab";
import { SignInScreen } from "@/components/sign-in-screen";
import { TodayTab } from "@/components/today-tab";
import { useJobs } from "@/components/waiting-work";
import { env } from "@/env";
import { resumeSession } from "@/lib/janitor-api";
import { dropPendingLabel } from "@/lib/pending-label";
import { type Problem, problemMessage } from "@/lib/problems";
import {
  browserSessionStorage,
  type EndReason,
  JanitorSession,
  type Person,
} from "@/lib/session";
import { usePunchOutbox } from "@/lib/use-punch-outbox";
import { useWorkQueue } from "@/lib/use-work-queue";
import { clearQueuedWork } from "@/lib/work-queue";

type Tab = "today" | "me";

/** What the one screen on the phone shows. Only one is ever on screen. */
type Screen =
  | { readonly name: "checking" }
  | { readonly name: "not-connected" }
  | { readonly name: "sign-in"; readonly notice: string | null }
  | { readonly name: "resume-failed"; readonly problem: Problem }
  | { readonly name: "signed-in"; readonly person: Person };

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
 * Janitor: sign in with a work account (emailed code), then the Today and Me tabs.
 * Session state lives in this tab only (sessionStorage); nothing is stored in
 * localStorage or IndexedDB except the install hint's own record
 * (docs/design/janitor.md).
 */
export function JanitorApp() {
  // The same placeholder on the server and the first browser paint; the session
  // is read only after mount.
  const [screen, setScreen] = useState<Screen>({ name: "checking" });
  const [session, setSession] = useState<JanitorSession | null>(null);
  const [tab, setTab] = useState<Tab>("today");
  const [signingOut, setSigningOut] = useState(false);
  const online = useOnline();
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
    const next = new JanitorSession({
      origin,
      storage: browserSessionStorage(),
    });
    setSession(next);
    const stop = next.onEnded((reason) =>
      setScreen({ name: "sign-in", notice: ENDED_NOTICE[reason] })
    );
    if (next.hasSession()) {
      void resume(next, setScreen);
    } else {
      setScreen({ name: "sign-in", notice: null });
    }
    return stop;
  }, []);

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
    setScreen({ name: "sign-in", notice: null });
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
            onSignedIn={(person) => {
              setTab("today");
              setScreen({ name: "signed-in", person });
            }}
            session={session}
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
