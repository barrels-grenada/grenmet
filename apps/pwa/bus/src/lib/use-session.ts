import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import {
  cleanCallbackUrl,
  PENDING_KEY,
  readCallback,
  startSignIn,
} from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { env } from "@/env";
import { forgetPerson } from "@/lib/phone-store";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";
import type { EndReason, Person, PersonChange } from "@/lib/session";
import {
  BusSession,
  browserLocalStorage,
  browserSessionStorage,
} from "@/lib/session";
import {
  BUS_APP,
  redeemSignIn,
  resumeSession,
  returnAddress,
  signedOutAddress,
} from "@/lib/sign-in";
import { clearWorkOf, countWaiting } from "@/lib/work-queue";

/** Where the person stands with signing in. Only one is ever on screen. */
export type Gate =
  | { readonly name: "checking" }
  | { readonly name: "not-connected" }
  | {
      readonly name: "sign-in";
      readonly notice: string | null;
      readonly problem?: Problem | null;
    }
  | { readonly name: "resume-failed"; readonly message: string }
  /** Somebody else signed in on this phone in another window. */
  | { readonly name: "replaced"; readonly who: PersonChange }
  /** `person` is null while the app was opened without signal. */
  | {
      readonly name: "signed-in";
      readonly ownerId: string;
      readonly person: Person | null;
    };

const ENDED: Record<EndReason, string> = {
  dropped: "You were signed out because the connection dropped.",
  expired: "You have been signed out.",
};

const NO_STORAGE: PendingStorage = {
  getItem: () => null,
  removeItem: () => undefined,
  setItem: () => undefined,
};

function hasReturnParams(): boolean {
  const params = new URL(window.location.href).searchParams;
  return params.has("code") || params.has("error");
}

/**
 * Signing in and out, and opening again without signal. The rules are Janitor's
 * (ADR-0086) with one difference: a phone that still holds a session opens on
 * that person's saved runs and times when the server cannot be reached.
 */
export function useSession(navigate: (url: string) => void) {
  const [gate, setGate] = useState<Gate>({ name: "checking" });
  const [session, setSession] = useState<BusSession | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const returnHandled = useRef(false);
  const held = useRef<BusSession | null>(null);

  const resume = useCallback(async (current: BusSession) => {
    const ownerId = current.ownerId();
    if (ownerId === null) {
      setGate({ name: "checking" });
    } else if (!navigator.onLine) {
      setGate({ name: "signed-in", ownerId, person: null });
      return;
    }
    const outcome = await resumeSession(current);
    if (outcome.ok) {
      return; // `onPerson` has shown the person.
    }
    if (outcome.problem.kind === "session-ended") {
      if (current.hasSession()) {
        setGate({ name: "sign-in", notice: `${ENDED.expired} Sign in again.` });
      }
      return;
    }
    setGate(
      ownerId === null
        ? { name: "resume-failed", message: problemMessage(outcome.problem) }
        : { name: "signed-in", ownerId, person: null }
    );
  }, []);

  useEffect(() => {
    const origin = env.API_URL;
    if (origin === null) {
      setGate({ name: "not-connected" });
      return;
    }
    // One session per mount: React runs this effect twice in development, and a
    // second session would refresh the same token at once (#3047).
    held.current ??= new BusSession({
      origin,
      storage: browserLocalStorage(),
    });
    const next = held.current;
    setSession(next);
    let owner = next.ownerId();
    const stopPerson = next.onPerson((person) => {
      owner = person.id;
      setGate({ name: "signed-in", ownerId: person.id, person });
    });
    // Both windows hold the other person's session now. The first person's
    // screens close, and their work is not sent or deleted from here.
    const stopReplaced = next.onReplaced((who) =>
      setGate({ name: "replaced", who })
    );
    const stopEnded = next.onEnded((reason) => {
      // Waiting work outlives the session; the same person's next sign-in sends it.
      const waiting = owner === null ? 0 : countWaiting(owner);
      const what =
        waiting > 0
          ? ` What you did without signal (${waiting}) is still on this phone and goes out when you are back.`
          : "";
      setGate({
        name: "sign-in",
        notice: `${ENDED[reason]} Sign in again.${what}`,
      });
    });
    const stopWatching = next.watchStorage(window);
    const stop = () => {
      stopPerson();
      stopReplaced();
      stopEnded();
      stopWatching();
    };
    if (returnHandled.current) {
      return stop; // the first run is already working on this return
    }
    returnHandled.current = true;
    const attempt = browserSessionStorage();
    if (next.hasSession()) {
      // A pasted or stale return while signed in is ignored: the address is
      // cleaned, the attempt is dropped and the session stays.
      if (hasReturnParams()) {
        window.history.replaceState(
          null,
          "",
          cleanCallbackUrl(window.location.href)
        );
        attempt?.removeItem(PENDING_KEY);
      }
      void resume(next);
      return stop;
    }
    const returned = readCallback(
      window.location.href,
      attempt ?? NO_STORAGE,
      (url) => window.history.replaceState(null, "", url)
    );
    if (returned.kind === "code") {
      void redeemSignIn(next, origin, env.AUTH_URL, returned).then(
        (outcome) => {
          if (!outcome.ok) {
            setGate({
              name: "sign-in",
              notice: null,
              problem: outcome.problem,
            });
          }
        }
      );
    } else {
      setGate({
        name: "sign-in",
        notice:
          returned.kind === "invalid"
            ? "That sign-in did not finish. Try again."
            : null,
      });
    }
    return stop;
  }, [resume]);

  async function signIn() {
    const attempt = browserSessionStorage();
    if (!attempt) {
      throw new Error("No storage for the sign-in attempt");
    }
    await startSignIn(
      {
        app: BUS_APP,
        authUrl: env.AUTH_URL,
        freshCredential: session?.needsFreshCredential() ?? false,
        redirectUri: returnAddress(),
      },
      attempt,
      navigate
    );
  }

  /** Signs this person out. What somebody else has waiting here stays. */
  async function signOut(ownerId: string, beforeWipe?: () => void) {
    setSigningOut(true);
    beforeWipe?.();
    clearWorkOf(ownerId);
    forgetPerson(ownerId);
    await session?.signOut();
    setSigningOut(false);
    // The screen leaves the signed-in view first, so a Back from the next page
    // cannot show the last person's name or stop to the next one.
    setGate({ name: "sign-in", notice: null });
    if (navigator.onLine) {
      navigate(signedOutAddress(env.AUTH_URL));
    }
  }

  return {
    gate,
    goOn: (person: Person) =>
      setGate({ name: "signed-in", ownerId: person.id, person }),
    retry: () => {
      if (session) {
        void resume(session);
      }
    },
    session,
    signIn,
    signOut,
    signingOut,
  };
}
