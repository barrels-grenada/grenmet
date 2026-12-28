"use client";

import type { AppTabs } from "@barrelsgd/pwa-kit/components/app-bar";
import { AppTop } from "@barrelsgd/pwa-kit/components/app-top";
import { OfflineNotice } from "@barrelsgd/pwa-kit/components/no-connection";
import type { CountedWork } from "@barrelsgd/pwa-kit/components/shared-phone";
import {
  SignOutQuestion,
  StillSignedIn,
} from "@barrelsgd/pwa-kit/components/shared-phone";
import { leaveApp, useBackStep } from "@barrelsgd/pwa-kit/lib/back-step";
import {
  deleteDrafts,
  draftKeys,
  draftWork,
  sweepDrafts,
} from "@barrelsgd/pwa-kit/lib/draft";
import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  readSignIn,
  signInFinished,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import type { Dispatch, SetStateAction } from "react";
import { useCallback, useEffect, useRef, useState } from "react";
import { BusinessPicker } from "@/components/business-picker";
import { SignInScreen } from "@/components/sign-in-screen";
import type { Tab } from "@/components/workspace";
import { Workspace } from "@/components/workspace";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import type { EndReason, SignedIn } from "@/lib/session";
import { browserLocalStorage, VanSession } from "@/lib/session";
import type { BusinessChoice } from "@/lib/van-api";
import {
  listBusinesses,
  redeemSignIn,
  returnAddress,
  VAN_APP,
} from "@/lib/van-api";

/** What the one screen on the phone shows. Only one is ever on screen. */
type Screen =
  | { readonly name: "checking" }
  | { readonly name: "not-connected" }
  | {
      readonly name: "sign-in";
      readonly notice: string | null;
      readonly problem?: Problem | null;
      /** Set when a sign-in failed while this person's session is on the phone. */
      readonly still?: {
        /** After a sign-out that found somebody else, no sign-in failed. */
        readonly afterSignOut?: boolean;
        readonly person: SignedIn | null;
      };
    }
  | {
      readonly name: "businesses";
      readonly businesses: BusinessChoice[] | null;
      /** The business that was open: Back returns to it. */
      readonly from: BusinessChoice | null;
      readonly problem: Problem | null;
      /** A try again still opens the business chosen earlier. */
      readonly resume: boolean;
    }
  | { readonly name: "work"; readonly business: BusinessChoice };

const NOT_FINISHED_NOTICE = "That sign-in did not finish. Try again.";
const NOT_CHECKED_NOTICE =
  "No answer, so this phone cannot check who is signed in. Nobody was signed out. Try again when the signal is back.";

/** This tab's sessionStorage (the sign-in attempt lives only for the round trip). */
function attemptStorage(): PendingStorage | null {
  try {
    return window.sessionStorage;
  } catch {
    return null;
  }
}

/** auth.barrels.gd's "you signed out" page for a phone app (`device=1`). */
export function signedOutAddress(authUrl: string): string {
  const url = new URL("/signed-out", authUrl);
  url.searchParams.set("app", VAN_APP);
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
  expired: "Your Salesbus session has ended. Sign in again.",
  dropped: "You were signed out because the connection dropped. Sign in again.",
  replaced: "Someone else signed in on this phone. Sign in again to go on.",
};

/** Why the session ended, with the email of the person who signed in since. */
function endedNotice(reason: EndReason, by?: string): string {
  return reason === "replaced" && by
    ? `Someone else signed in on this phone: ${by}. Sign in again to go on.`
    : ENDED_NOTICE[reason];
}

/**
 * Salesbus: sign in at auth.barrels.gd (ADR-0086), pick a business, then work
 * the day's route. The session token is kept in localStorage (30 days, 14 idle,
 * ended by the server); the access token stays in memory. The sign-in attempt
 * (verifier and state) lives in sessionStorage for the round trip only.
 */
export function VanApp({
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly navigate?: (url: string) => void;
}) {
  // The same placeholder on the server and the first browser paint; the session
  // is read only after mount.
  const [screen, setScreen] = useState<Screen>({ name: "checking" });
  const [session, setSession] = useState<VanSession | null>(null);
  const sessionRef = useRef<VanSession | null>(null);
  const returnHandled = useRef(false);
  const [notSignedOut, setNotSignedOut] = useState(false);
  const from = screen.name === "businesses" ? screen.from : null;
  useBackStep(from !== null, () => {
    if (from) {
      setScreen({ name: "work", business: from });
    }
  });

  useEffect(() => {
    const origin = env.API_URL;
    if (origin === null) {
      setScreen({ name: "not-connected" });
      return;
    }
    // One session per mount: React runs this effect twice in development, and a
    // second session would refresh the same token at once, which the server
    // treats as a replay and ends (#3047).
    sessionRef.current ??= new VanSession({
      origin,
      storage: browserLocalStorage(),
    });
    const next = sessionRef.current;
    sweepDrafts(browserLocalStorage(), VAN_APP);
    setSession(next);
    const stopEnded = next.onEnded((reason, by) =>
      setScreen({ name: "sign-in", notice: endedNotice(reason, by) })
    );
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopEnded();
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
      void redeemSignIn(next, origin, env.AUTH_URL, returned).then(
        (outcome) => {
          signInFinished(attempt);
          if (outcome.ok) {
            void openBusinesses(next, setScreen, true);
          } else {
            void showFailedSignIn(next, setScreen, {
              notice: null,
              problem: outcome.problem,
            });
          }
        }
      );
    } else if (returned.kind === "invalid") {
      void showFailedSignIn(next, setScreen, { notice: NOT_FINISHED_NOTICE });
    } else if (next.hasSession()) {
      void openBusinesses(next, setScreen, true);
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
        app: VAN_APP,
        authUrl: env.AUTH_URL,
        freshCredential: session?.needsFreshCredential() ?? false,
        redirectUri: returnAddress(),
      },
      attempt,
      (url) => leaveApp(url, navigate)
    );
  }

  /**
   * Signs `leaving` out and deletes what they had not finished on this phone. When
   * somebody else is signed in by now it does neither, and says who that is.
   */
  async function signOut(
    leaving: SignedIn | null,
    counted: readonly CountedWork[]
  ) {
    if (!session) {
      return;
    }
    setNotSignedOut(false);
    const storage = browserLocalStorage();
    const result = await session.signOut(leaving?.id ?? null, () =>
      deleteDrafts(
        storage,
        counted.map((work) => work.key)
      )
    );
    if (result !== "signed-out") {
      setNotSignedOut(result === "not-checked");
      const person = session.person();
      if (result === "somebody-else" && person) {
        setScreen({
          name: "sign-in",
          notice: null,
          still: { afterSignOut: true, person },
        });
      }
      return;
    }
    if (leaving) {
      // Also what was typed while the server was asked.
      deleteDrafts(storage, draftKeys(storage, VAN_APP, leaving.id));
    }
    // The signed-in view goes first, so a Back from the next page cannot show it.
    setScreen({ name: "sign-in", notice: null });
    // Online, go on to auth.barrels.gd, which offers to end this browser's Barrels
    // account session too (ADR-0086): otherwise the next person on a shared phone
    // would still find the account signed in. Offline, the fresh-credential flag
    // set by `signOut` makes the next sign-in ask for one.
    if (navigator.onLine) {
      leaveApp(signedOutAddress(env.AUTH_URL), navigate);
    }
  }

  const person = session?.person() ?? null;
  const top = (tabs: AppTabs<Tab> | null) => (
    <VanTop
      notSignedOut={notSignedOut}
      onSignOut={signOut}
      onSwitch={(business) => {
        if (session) {
          void openBusinesses(session, setScreen, false, business);
        }
      }}
      person={person}
      screen={screen}
      tabs={tabs}
    />
  );
  const working = screen.name === "work";
  const onSessionEnded = useCallback(() => setScreen(endedScreen), []);

  return (
    <main
      className={`pwa-screen mx-auto flex min-h-dvh w-full max-w-xl flex-col px-5 ${
        working
          ? "h-dvh min-h-0 overflow-hidden md:max-w-none md:px-0 md:[&_header_nav_svg]:hidden"
          : "gap-5 pt-[max(1rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))]"
      }`}
    >
      {working ? null : top(null)}

      {screen.name === "checking" ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading…
        </p>
      ) : null}

      {screen.name === "not-connected" ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          Salesbus is not connected to its service, so it cannot sign you in
          yet.
        </p>
      ) : null}

      {screen.name === "sign-in" && session ? (
        <SignInArea onSignOut={signOut} onStart={beginSignIn} screen={screen} />
      ) : null}

      {screen.name === "businesses" && session ? (
        <BusinessPicker
          businesses={screen.businesses}
          kept={
            draftKeys(browserLocalStorage(), VAN_APP, person?.id).length > 0
          }
          onPick={(business) => {
            session.chooseBusiness(business.id);
            setScreen({ name: "work", business });
          }}
          onRetry={() =>
            void openBusinesses(session, setScreen, screen.resume, screen.from)
          }
          problem={screen.problem}
        />
      ) : null}

      {screen.name === "work" && session ? (
        <Workspace
          business={screen.business}
          key={screen.business.id}
          onSessionEnded={onSessionEnded}
          session={session}
          top={top}
        />
      ) : null}
    </main>
  );
}

/** The top line, with the question before a sign-out that deletes something. */
function VanTop({
  notSignedOut,
  onSignOut,
  onSwitch,
  person,
  screen,
  tabs,
}: {
  readonly notSignedOut: boolean;
  readonly onSignOut: (
    leaving: SignedIn | null,
    counted: readonly CountedWork[]
  ) => Promise<void>;
  readonly onSwitch: (from: BusinessChoice) => void;
  readonly person: SignedIn | null;
  readonly screen: Screen;
  readonly tabs: AppTabs<Tab> | null;
}) {
  const [asking, setAsking] = useState(false);
  useBackStep(asking, () => setAsking(false));
  const signedIn = screen.name === "businesses" || screen.name === "work";
  const business = screen.name === "work" ? screen.business : null;
  return (
    <AppTop
      app="Salesbus"
      business={business?.name ?? null}
      icon="van"
      notice={notSignedOut ? NOT_CHECKED_NOTICE : null}
      onSignOut={() => {
        if (unfinishedOf(person).length > 0) {
          setAsking(true);
        } else {
          void onSignOut(person, []);
        }
      }}
      onSwitch={() => {
        if (business) {
          onSwitch(business);
        }
      }}
      person={signedIn ? { email: person?.email ?? null } : null}
      question={
        asking && signedIn ? (
          <SignOutQuestion
            onSignOut={async (counted) => {
              await onSignOut(person, counted);
              setAsking(false);
            }}
            onStay={() => setAsking(false)}
            work={() => unfinishedOf(person)}
          />
        ) : null
      }
      tabs={tabs}
    />
  );
}

/** The sign-in screen, and after a failed sign-in whose session is still here. */
function SignInArea({
  onSignOut,
  onStart,
  screen,
}: {
  readonly onSignOut: (
    leaving: SignedIn | null,
    counted: readonly CountedWork[]
  ) => unknown;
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
          name={person?.email ?? null}
          onSignOut={(counted) => onSignOut(person, counted)}
          work={() => unfinishedOf(person)}
        />
      ) : null}
      <OfflineNotice>Sign-in waits until the signal is back.</OfflineNotice>
      <SignInScreen notice={notice} onStart={onStart} problem={problem} />
    </>
  );
}

/** What this person has not finished: their sign-out deletes it. */
function unfinishedOf(person: SignedIn | null): CountedWork[] {
  return draftWork(browserLocalStorage(), VAN_APP, person);
}

type Setter = Dispatch<SetStateAction<Screen>>;

/** Sign-in after an ended session. A screen that already says why keeps its words. */
function endedScreen(now: Screen): Screen {
  return now.name === "sign-in"
    ? now
    : { name: "sign-in", notice: ENDED_NOTICE.expired };
}

/**
 * A sign-in that failed signs nobody out, so where a session is still on the phone
 * the screen says whose it is.
 */
async function showFailedSignIn(
  session: VanSession,
  setScreen: Setter,
  why: { readonly notice: string | null; readonly problem?: Problem }
): Promise<void> {
  if (session.hasSession()) {
    setScreen({ name: "sign-in", ...why, still: { person: null } });
    const person = await session.whoIsSignedIn();
    if (session.hasSession()) {
      setScreen({ name: "sign-in", ...why, still: { person } });
      return;
    }
  }
  setScreen({ name: "sign-in", ...why });
}

/**
 * Loads the businesses. On a fresh load (`resume`) a business chosen earlier in
 * this tab opens straight away. An ended session returns to sign-in.
 */
async function openBusinesses(
  session: VanSession,
  setScreen: Setter,
  resume: boolean,
  from: BusinessChoice | null = null
): Promise<void> {
  const list = { name: "businesses", from, resume } as const;
  setScreen({ ...list, businesses: null, problem: null });
  // Not over a business that Back has opened again meanwhile.
  const answer = (next: Screen) =>
    setScreen((now) => (now.name === "businesses" ? next : now));
  const before = session.person();
  const outcome = await listBusinesses(session);
  if (!outcome.ok && outcome.problem.kind === "session-ended") {
    setScreen(endedScreen);
    return;
  }
  if (!session.hasSession() || (before && session.person()?.id !== before.id)) {
    return; // Too late: that person's screens have closed.
  }
  if (!outcome.ok) {
    answer({ ...list, businesses: null, problem: outcome.problem });
    return;
  }
  const chosen = resume ? session.chosenBusiness() : null;
  const business = outcome.value.find((row) => row.id === chosen);
  if (business) {
    answer({ name: "work", business });
    return;
  }
  answer({ ...list, businesses: outcome.value, problem: null });
}
