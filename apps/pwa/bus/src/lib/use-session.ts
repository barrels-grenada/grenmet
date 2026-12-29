import { leaveApp } from "@barrelsgd/pwa-kit/lib/back-step";
import type { PendingStorage } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { readSignIn, startSignIn } from "@barrelsgd/pwa-kit/lib/sign-in-client";
import { useEffect, useRef, useState } from "react";
import { env } from "@/env";
import type { Gate } from "@/lib/gate";
import {
  endedNotice,
  resume,
  settle,
  showFailedSignIn,
  stay,
  stillHere,
  takeOver,
} from "@/lib/gate";
import { forgetPerson } from "@/lib/phone-store";
import type { Person } from "@/lib/session";
import {
  BusSession,
  browserLocalStorage,
  browserSessionStorage,
} from "@/lib/session";
import {
  BUS_APP,
  redeemSignIn,
  returnAddress,
  signedOutAddress,
} from "@/lib/sign-in";
import type { CountedJob } from "@/lib/work-queue";
import { deleteJobs } from "@/lib/work-queue";

const NOT_FINISHED = "That sign-in did not finish. Try again.";

/** A storage that holds nothing: a return is still read and its address cleaned. */
const NO_STORAGE: PendingStorage = {
  getItem: () => null,
  removeItem: () => undefined,
  setItem: () => undefined,
};

/**
 * Signing in and out, and opening again without signal. The rules are Janitor's
 * (ADR-0086) with one difference: a phone that still holds a session opens on
 * that person's saved runs and times when the server cannot be reached.
 */
export function useSession(navigate: (url: string) => void) {
  const [gate, setGate] = useState<Gate>({ name: "checking" });
  const [session, setSession] = useState<BusSession | null>(null);
  const [signingOut, setSigningOut] = useState(false);
  const [notSignedOut, setNotSignedOut] = useState(false);
  const returnHandled = useRef(false);
  const held = useRef<BusSession | null>(null);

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
      // Opened without signal: now the phone knows the name too.
      setGate((now) =>
        now.name === "signed-in" && now.ownerId === person.id
          ? { ...now, person }
          : now
      );
    });
    // Both windows hold the other person's session now. The first person's
    // screens close, and their work is not sent or deleted from here.
    const stopReplaced = next.onReplaced((who) =>
      setGate({ name: "replaced", who })
    );
    const stopEnded = next.onEnded((reason) =>
      // A sign-in that is held goes on without the session that ended.
      setGate((now) =>
        now.name === "ask"
          ? now
          : { name: "sign-in", notice: endedNotice(reason, owner) }
      )
    );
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
    // With a session stored, only a return this window started counts. A window
    // reloaded while it finished one says so.
    const returned = readSignIn(
      window.location.href,
      browserSessionStorage() ?? NO_STORAGE,
      (url) => window.history.replaceState(null, "", url),
      next.hasSession()
    );
    if (returned.kind === "code") {
      void redeemSignIn(origin, env.AUTH_URL, returned).then((outcome) =>
        outcome.ok
          ? settle(next, outcome.value, setGate)
          : showFailedSignIn(next, setGate, {
              notice: null,
              problem: outcome.problem,
            })
      );
    } else if (returned.kind === "invalid") {
      void showFailedSignIn(next, setGate, { notice: NOT_FINISHED });
    } else if (next.hasSession()) {
      void resume(next, setGate);
    } else {
      setGate({ name: "sign-in", notice: null });
    }
    return stop;
  }, []);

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
      (url) => leaveApp(url, navigate)
    );
  }

  /**
   * Signs this person out and deletes the work the screen counted, nothing else.
   * When somebody else is signed in by now it does neither, and says who that is.
   */
  async function signOut(
    ownerId: string | null,
    counted: readonly CountedJob[],
    closeQueue?: () => void
  ) {
    if (!session) {
      return;
    }
    setSigningOut(true);
    setNotSignedOut(false);
    const result = await session.signOut(ownerId, () => {
      closeQueue?.();
      deleteJobs(counted);
      if (ownerId !== null) {
        forgetPerson(ownerId);
      }
    });
    setSigningOut(false);
    if (result !== "signed-out") {
      setNotSignedOut(result === "not-checked");
      setGate((now) => stillHere(now, result, session));
      return;
    }
    // The screen leaves the signed-in view first, so a Back from the next page
    // cannot show the last person's name or stop to the next one.
    setGate({ name: "sign-in", notice: null });
    if (navigator.onLine) {
      leaveApp(signedOutAddress(env.AUTH_URL), navigate);
    }
  }

  return {
    gate,
    /** After "Go on as": the work that screen counted goes, and no other. */
    goOn: (person: Person, counted: readonly CountedJob[]) => {
      deleteJobs(counted);
      setNotSignedOut(false);
      setGate({ name: "signed-in", ownerId: person.id, person });
    },
    /** A sign-out got no answer to who is signed in, so nobody was signed out. */
    notSignedOut,
    retry: () => {
      if (session) {
        void resume(session, setGate);
      }
    },
    session,
    signIn,
    signOut,
    signingOut,
    stay: (asked: Extract<Gate, { name: "ask" }>) =>
      session ? stay(session, asked, setGate, navigate) : undefined,
    takeOver: (
      asked: Extract<Gate, { name: "ask" }>,
      counted: readonly CountedJob[]
    ) =>
      session ? takeOver(session, asked.login, counted, setGate) : undefined,
  };
}
