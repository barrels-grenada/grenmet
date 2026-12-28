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
import { useEffect, useRef, useState } from "react";
import { BusinessPicker } from "@/components/business-picker";
import { SignInScreen } from "@/components/sign-in-screen";
import { Till } from "@/components/till";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import {
  deleteRecords,
  sweepExpiredAttempts,
  unsettledRecords,
} from "@/lib/sale-attempt";
import type { EndReason, SignedIn } from "@/lib/session";
import {
  browserLocalStorage,
  browserSessionStorage,
  ShopSession,
} from "@/lib/session";
import type { BusinessChoice } from "@/lib/shop-api";
import {
  listBusinesses,
  redeemSignIn,
  returnAddress,
  SHOP_APP,
} from "@/lib/shop-api";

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
  | { readonly name: "till"; readonly business: BusinessChoice };

const SETTLE_FIRST =
  "Settle the sale in progress first (check it on the Sell tab) before switching business or signing out.";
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
  url.searchParams.set("app", SHOP_APP);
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
  expired: "Your Shop Keeper session has ended. Sign in again.",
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
 * Shop Keeper: sign in at auth.barrels.gd (ADR-0086), pick a business, then the
 * till (sell, receipt, today). The session token is kept in localStorage (the
 * server ends it); the access token stays in memory. The sign-in attempt
 * (verifier and state) and the sale in flight live in sessionStorage.
 */
export function ShopApp({
  navigate = (url: string) => window.location.assign(url),
}: {
  readonly navigate?: (url: string) => void;
}) {
  // Renders the same placeholder on the server and the first browser paint; the
  // session is read only after mount, so no stored value reaches the server render.
  const [screen, setScreen] = useState<Screen>({ name: "checking" });
  const [session, setSession] = useState<ShopSession | null>(null);
  const sessionRef = useRef<ShopSession | null>(null);
  // True while a sale may exist on the server: signing out waits until it is settled.
  const [salePending, setSalePending] = useState(false);
  /** Set while the app asks before a sign-out that deletes something. */
  const [leaving, setLeaving] = useState<SignedIn | null>(null);
  const returnHandled = useRef(false);
  const [notSignedOut, setNotSignedOut] = useState(false);
  const from = screen.name === "businesses" ? screen.from : null;
  useBackStep(from !== null, () => {
    if (from) {
      setScreen({ name: "till", business: from });
    }
  });
  useBackStep(leaving !== null, () => setLeaving(null));

  useEffect(() => {
    const origin = env.API_URL;
    if (origin === null) {
      setScreen({ name: "not-connected" });
      return;
    }
    // One session per mount: React runs this effect twice in development, and a
    // second session would refresh the same token at once, which the server
    // treats as a replay and ends (#3047).
    sessionRef.current ??= new ShopSession({
      origin,
      storage: browserLocalStorage(),
    });
    const next = sessionRef.current;
    // Records a forced session end left behind: expired ones go when the app is opened
    // (#3881). A home-screen app is mostly shown again without a new start.
    const sweepOld = () => {
      if (document.visibilityState === "visible") {
        sweepExpiredAttempts(browserLocalStorage());
      }
    };
    sweepExpiredAttempts(browserLocalStorage());
    sweepDrafts(browserLocalStorage(), SHOP_APP);
    document.addEventListener("visibilitychange", sweepOld);
    setSession(next);
    const stopEnded = next.onEnded((reason, by) =>
      setScreen({ name: "sign-in", notice: endedNotice(reason, by) })
    );
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopEnded();
      stopWatching();
      document.removeEventListener("visibilitychange", sweepOld);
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
        app: SHOP_APP,
        authUrl: env.AUTH_URL,
        freshCredential: session?.needsFreshCredential() ?? false,
        redirectUri: returnAddress(),
      },
      attempt,
      (url) => leaveApp(url, navigate)
    );
  }

  function pickBusiness(business: BusinessChoice) {
    if (!session) {
      return;
    }
    session.chooseBusiness(business.id);
    setScreen({ name: "till", business });
  }

  /**
   * Signs `leaving` out and deletes the records the screen counted, nothing else.
   * When somebody else is signed in by now it does neither, and says who that is.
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
    const result = await session.signOut(leaving?.id ?? null, () => {
      deleteRecords(storage, counted);
      deleteDrafts(
        storage,
        counted.map((work) => work.key)
      );
    });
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
      // Also a basket filled while the server was asked.
      deleteDrafts(storage, draftKeys(storage, SHOP_APP, leaving.id));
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

  const signedIn = screen.name === "businesses" || screen.name === "till";
  const open = screen.name === "till" ? screen.business : null;

  /** The top line, and what must be read before anything under it. */
  function top(tabs: AppTabs<"sell" | "today"> | null) {
    const person = session?.person() ?? null;
    return (
      <AppTop
        app="Shop Keeper"
        business={open?.name ?? null}
        icon="store"
        notice={notSignedOut ? NOT_CHECKED_NOTICE : null}
        onSignOut={() => {
          if (recordsOf(person).length > 0) {
            setLeaving(person);
          } else {
            void signOut(person, []);
          }
        }}
        onSwitch={() => {
          if (session && open) {
            void openBusinesses(session, setScreen, false, open);
          }
        }}
        person={signedIn ? { email: person?.email ?? null } : null}
        question={
          leaving && !salePending && signedIn ? (
            <SignOutQuestion
              onSignOut={async (counted) => {
                await signOut(leaving, counted);
                setLeaving(null);
              }}
              onStay={() => setLeaving(null)}
              waitingWords="not confirmed"
              work={() => recordsOf(leaving)}
            />
          ) : null
        }
        tabs={tabs}
        wait={salePending ? SETTLE_FIRST : null}
      />
    );
  }

  return (
    <main
      className={`pwa-screen mx-auto flex min-h-dvh w-full max-w-xl flex-col gap-4 px-4 pt-[max(0.5rem,env(safe-area-inset-top))] pb-[max(6rem,calc(5rem+env(safe-area-inset-bottom)))] ${
        screen.name === "till"
          ? "md:h-dvh md:min-h-0 md:max-w-none md:gap-0 md:overflow-hidden md:p-0"
          : ""
      }`}
    >
      {screen.name === "till" ? null : top(null)}

      {screen.name === "checking" ? (
        <p className="text-pwa-muted text-base" role="status">
          Loading…
        </p>
      ) : null}

      {screen.name === "not-connected" ? (
        <p className="bg-pwa-surface rounded-lg p-3 text-base" role="status">
          Shop Keeper is not connected to its service, so it cannot sign you in
          yet.
        </p>
      ) : null}

      {screen.name === "sign-in" && screen.still && session ? (
        <StillSignedIn
          failed={!screen.still.afterSignOut}
          key={screen.still.person?.id}
          name={screen.still.person?.email ?? null}
          onSignOut={(counted) =>
            signOut(screen.still?.person ?? null, counted)
          }
          waitingWords="not confirmed"
          work={() => recordsOf(screen.still?.person ?? null)}
        />
      ) : null}

      {screen.name === "sign-in" ? (
        <OfflineNotice>Sign-in waits until the signal is back.</OfflineNotice>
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
          kept={hasDrafts(session.person())}
          onPick={pickBusiness}
          onRetry={() =>
            void openBusinesses(session, setScreen, screen.resume, screen.from)
          }
          problem={screen.problem}
        />
      ) : null}

      {screen.name === "till" && session ? (
        <Till
          business={screen.business}
          key={screen.business.id}
          onPending={setSalePending}
          session={session}
          top={top}
        />
      ) : null}
    </main>
  );
}

/** A basket is kept on this phone, for this person or, while unknown, for anybody. */
function hasDrafts(person: SignedIn | null): boolean {
  return draftKeys(browserLocalStorage(), SHOP_APP, person?.id).length > 0;
}

/**
 * The sales, voids and baskets a sign-out would delete: none while nobody can be named.
 */
function recordsOf(person: SignedIn | null): CountedWork[] {
  const storage = browserLocalStorage();
  return person
    ? [
        ...unsettledRecords(storage, person.id).map((key) => ({
          key,
          name: person.email,
        })),
        ...draftWork(storage, SHOP_APP, person),
      ]
    : [];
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
  session: ShopSession,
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
 * Loads the businesses. On a fresh load (`resume`) a business chosen earlier opens straight away. Any ended session returns to sign-in.
 */
async function openBusinesses(
  session: ShopSession,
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
    answer({ name: "till", business });
    return;
  }
  answer({ ...list, businesses: outcome.value, problem: null });
}
