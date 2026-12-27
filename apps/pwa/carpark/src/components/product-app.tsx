"use client";

import { StillSignedIn } from "@barrelsgd/pwa-kit/components/shared-phone";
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
      readonly problem: Problem | null;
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

/** Signed in, the short name leaves room for both buttons on one line. */
function AppName({ short }: { readonly short: boolean }) {
  return (
    <p className="text-lg font-semibold">
      {short ? "Parking" : "Barrels Parking"}
    </p>
  );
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
  const online = useOnline();
  const returnHandled = useRef(false);
  const [notSignedOut, setNotSignedOut] = useState(false);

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
      navigate
    );
  }

  /** Signs `leaving` out. When somebody else is signed in by now it says who instead. */
  async function signOut(leaving: SignedIn | null) {
    if (!session) {
      return;
    }
    setNotSignedOut(false);
    const result = await session.signOut(leaving?.id ?? null);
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
    // The signed-in view goes first, so a Back from the next page cannot show it.
    setScreen({ name: "sign-in", notice: null });
    // Online, go on to auth.barrels.gd, which offers to end this browser's Barrels
    // account session too (ADR-0086): otherwise the next person on a shared phone
    // would still find the account signed in. Offline, the fresh-credential flag
    // set by `signOut` makes the next sign-in ask for one.
    if (navigator.onLine) {
      navigate(signedOutAddress(env.AUTH_URL));
    }
  }

  const signedIn = screen.name === "businesses" || screen.name === "work";

  return (
    <main className="pwa-screen mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-5 px-5 pt-[max(1.5rem,env(safe-area-inset-top))] pb-[max(1.5rem,env(safe-area-inset-bottom))] md:max-w-4xl">
      <header className="flex flex-wrap items-center justify-between gap-x-3">
        <AppName short={signedIn} />
        {signedIn ? (
          <div className="flex items-center gap-2">
            {screen.name === "work" && session ? (
              <button
                className="text-pwa-accent min-h-11 px-2 font-semibold whitespace-nowrap"
                onClick={() => void openBusinesses(session, setScreen, false)}
                type="button"
              >
                Switch business
              </button>
            ) : null}
            <button
              className="text-pwa-accent min-h-11 px-2 font-semibold whitespace-nowrap"
              onClick={() => void signOut(session?.person() ?? null)}
              type="button"
            >
              Sign out
            </button>
          </div>
        ) : null}
      </header>
      {signedIn && session?.person() ? (
        <p className="text-pwa-muted -mt-3 break-words">
          Signed in as {session.person()?.email}
        </p>
      ) : null}

      {online ? null : (
        <p
          className="bg-pwa-surface text-pwa-bad rounded-xl p-4 text-lg font-semibold"
          role="alert"
        >
          No connection. What you have entered stays on the screen; save again
          when the signal is back.
        </p>
      )}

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

      {screen.name === "sign-in" && screen.still && session ? (
        <StillSignedIn
          failed={!screen.still.afterSignOut}
          key={screen.still.person?.id}
          name={screen.still.person?.email ?? null}
          onSignOut={() => signOut(screen.still?.person ?? null)}
        />
      ) : null}

      {screen.name === "sign-in" && session ? (
        <SignInScreen
          notice={screen.notice}
          onStart={beginSignIn}
          problem={screen.problem}
        />
      ) : null}

      {screen.name === "businesses" && session ? (
        <BusinessPicker
          businesses={screen.businesses}
          onPick={(business) => {
            session.chooseBusiness(business.id);
            setScreen({ name: "work", business });
          }}
          onRetry={() => void openBusinesses(session, setScreen, false)}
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
  resume: boolean
): Promise<void> {
  setScreen({ name: "businesses", businesses: null, problem: null });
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
    setScreen({
      name: "businesses",
      businesses: null,
      problem: outcome.problem,
    });
    return;
  }
  const chosen = resume ? session.chosenBusiness() : null;
  const business = outcome.value.find((row) => row.id === chosen);
  if (business) {
    setScreen({ name: "work", business });
    return;
  }
  setScreen({ name: "businesses", businesses: outcome.value, problem: null });
}
