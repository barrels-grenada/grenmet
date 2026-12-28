"use client";

import { AccountBar } from "@barrelsgd/pwa-kit/components/account-bar";
import { OfflineNotice } from "@barrelsgd/pwa-kit/components/no-connection";
import type { CountedWork } from "@barrelsgd/pwa-kit/components/shared-phone";
import { StillSignedIn } from "@barrelsgd/pwa-kit/components/shared-phone";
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
import { useEffect, useRef, useState } from "react";
import { BusinessPicker } from "@/components/business-picker";
import { SignInScreen } from "@/components/sign-in-screen";
import { Workspace } from "@/components/workspace";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import type { BusinessChoice } from "@/lib/product-api";
import {
  APP_KEY,
  listBusinesses,
  redeemSignIn,
  returnAddress,
} from "@/lib/product-api";
import type { EndReason, SignedIn } from "@/lib/session";
import { AppSession, browserLocalStorage } from "@/lib/session";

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
  url.searchParams.set("app", APP_KEY);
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
  expired: "Your Barrels Parking session has ended. Sign in again.",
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
 * Barrels Parking: sign in at auth.barrels.gd (ADR-0086), pick a business, then work. The session token is kept in localStorage (30 days, 14 idle,
 * ended by the server); the access token stays in memory. The sign-in attempt
 * (verifier and state) lives in sessionStorage for the round trip only.
 */
export function ProductApp({
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly navigate?: (url: string) => void;
}) {
  // The same placeholder on the server and the first browser paint; the session
  // is read only after mount.
  const [screen, setScreen] = useState<Screen>({ name: "checking" });
  const [session, setSession] = useState<AppSession | null>(null);
  const sessionRef = useRef<AppSession | null>(null);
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
    sessionRef.current ??= new AppSession({
      origin,
      storage: browserLocalStorage(),
    });
    const next = sessionRef.current;
    sweepDrafts(browserLocalStorage(), APP_KEY);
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
        app: APP_KEY,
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
      deleteDrafts(storage, draftKeys(storage, APP_KEY, leaving.id));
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

  const signedIn = screen.name === "businesses" || screen.name === "work";
  const person = session?.person() ?? null;

  return (
    <main className="pwa-screen mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-5 px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] md:max-w-4xl">
      {signedIn && session ? (
        <AccountBar
          app="Parking"
          onSignOut={(counted) => signOut(session.person(), counted)}
          onSwitch={
            screen.name === "work"
              ? () =>
                  void openBusinesses(
                    session,
                    setScreen,
                    false,
                    screen.business
                  )
              : null
          }
          work={() => unfinishedOf(session.person())}
        />
      ) : (
        <header className="flex min-h-11 items-center">
          <p className="text-lg font-semibold">Barrels Parking</p>
        </header>
      )}
      {signedIn && person ? (
        <p className="text-pwa-muted -mt-3 break-words">
          Signed in as {person.email}
        </p>
      ) : null}

      {notSignedOut ? (
        <p
          className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
          role="alert"
        >
          {NOT_CHECKED_NOTICE}
        </p>
      ) : null}

      {screen.name === "checking" ? (
        <p className="text-pwa-muted text-lg" role="status">
          Loading…
        </p>
      ) : null}

      {screen.name === "not-connected" ? (
        <p className="bg-pwa-surface rounded-xl p-4 text-lg" role="status">
          Barrels Parking is not connected to its service, so it cannot sign you
          in yet.
        </p>
      ) : null}

      {screen.name === "sign-in" && session ? (
        <SignInArea onSignOut={signOut} onStart={beginSignIn} screen={screen} />
      ) : null}

      {screen.name === "businesses" && session ? (
        <BusinessPicker
          businesses={screen.businesses}
          kept={
            draftKeys(browserLocalStorage(), APP_KEY, person?.id).length > 0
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
          onSessionEnded={() => setScreen(endedScreen)}
          session={session}
        />
      ) : null}
    </main>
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
  return draftWork(browserLocalStorage(), APP_KEY, person);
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
  session: AppSession,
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
  session: AppSession,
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
