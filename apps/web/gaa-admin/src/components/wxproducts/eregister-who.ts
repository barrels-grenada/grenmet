import { SIGN_IN_OPEN_EVENT } from "@barrelsgd/admin-kit/lib/session-lock";
import { authGetUserMe } from "@barrelsgd/api-client";
import { useCallback, useEffect, useRef, useState } from "react";
import { waitForAccount } from "@/lib/page-account-client";
import { backgroundClient } from "./eregister-send";

/** Who is signed in while the page of an account is open. */
type Who = "asking" | "other" | "own" | "unknown";

/** Somebody comes back to the page, the connection does, or the page is unlocked. */
const SIGNS = ["focus", "online", SIGN_IN_OPEN_EVENT] as const;

/**
 * Whether everything in the form was typed while `userId` was the signed-in account.
 * The web server is asked when the page opens, each time somebody comes back to it, and
 * when it refused a write (`refused`). What is typed without an answer counts as
 * doubtful, and stays so. Asks nothing while it is not `on`.
 */
export function useWhoTypes(userId: string, on: boolean, refused: boolean) {
  const [who, setWho] = useState<Who>("asking");
  /** "open" until the answer: something was typed while it was asked. */
  const [doubt, setDoubt] = useState<"open" | boolean>(false);
  const latest = useRef(0);

  const ask = useCallback(async (): Promise<Who> => {
    latest.current += 1;
    const number = latest.current;
    // What the last question left open has no answer of its own.
    setDoubt((now) => now !== false);
    // Another account stays so until the server says otherwise.
    setWho((now) => (now === "other" ? now : "asking"));
    const id = await authGetUserMe({
      client: backgroundClient,
      signal: AbortSignal.timeout(10_000),
      throwOnError: false,
    })
      .then(({ data }) => data?.id)
      .catch(() => undefined);
    let answer: Who = "unknown";
    if (id) answer = id === userId ? "own" : "other";
    // A newer question is out or answered: this answer may be out of date.
    if (latest.current !== number) return "unknown";
    if (id) setWho(answer);
    else setWho((now) => (now === "other" ? now : "unknown"));
    setDoubt((now) => (now === "open" ? id !== userId : now));
    return answer;
  }, [userId]);

  useEffect(() => {
    if (!on) return;
    const back = () => {
      if (document.visibilityState === "visible") ask();
    };
    ask();
    for (const sign of SIGNS) window.addEventListener(sign, back);
    document.addEventListener("visibilitychange", back);
    return () => {
      latest.current += 1;
      for (const sign of SIGNS) window.removeEventListener(sign, back);
      document.removeEventListener("visibilitychange", back);
    };
  }, [ask, on]);

  useEffect(() => {
    if (!(on && refused)) return;
    // It may have changed hands without a sign of it.
    setDoubt(true);
    ask();
  }, [ask, on, refused]);

  useEffect(() => {
    if (who === "other") waitForAccount(true);
    if (who === "own") waitForAccount(false);
  }, [who]);
  // Another page waits for nobody.
  useEffect(() => {
    if (!on) return;
    return () => waitForAccount(false);
  }, [on]);

  return {
    /** Asks again who is signed in, for a step that only this account may take. */
    ask,
    /** Not settled yet counts too: "open" waits for an answer. */
    doubtful: doubt !== false,
    /** It stays so: somebody has to look. */
    unsure: doubt === true,
    /** Another account is signed in: this page can save nothing. */
    elsewhere: who === "other",
    /** This page is known to be with its own account. */
    own: who === "own",
    /** The number of the last question who is signed in. */
    question: () => latest.current,
    /** Another form: empty, or one that is `sure` to be of this account. */
    settle(sure: boolean) {
      setDoubt(!sure);
    },
    /** Called for each change that a person makes. */
    touch() {
      if (who === "own") return;
      setDoubt((now) => now || (who === "asking" ? "open" : true));
    },
  };
}
