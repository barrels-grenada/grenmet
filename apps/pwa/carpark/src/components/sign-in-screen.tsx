"use client";

import { AskToJoin } from "@barrelsgd/pwa-kit/components/ask-to-join";
import { useOnline } from "@barrelsgd/pwa-kit/lib/use-online";
import { useEffect, useState } from "react";
import { env } from "@/env";
import type { Problem } from "@/lib/problems";
import { problemMessage } from "@/lib/problems";

interface SignInScreenProps {
  readonly notice: string | null;
  /** Starts the round trip to auth.barrels.gd (ADR-0086). */
  readonly onStart: () => Promise<void>;
  readonly problem?: Problem | null;
}

const BUTTON =
  "min-h-11 w-full rounded-lg bg-pwa-accent px-4 font-semibold text-pwa-on-accent disabled:opacity-60";

/** Sign in with the Barrels account, at auth.barrels.gd. No form here. */
export function SignInScreen({ notice, onStart, problem }: SignInScreenProps) {
  // Offline the sign-in site would open as the browser's own error page.
  const online = useOnline();
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

  // Going back from the sign-in site can bring this page back as it was left.
  useEffect(() => {
    const onShow = (event: PageTransitionEvent) => {
      if (event.persisted) {
        setBusy(false);
      }
    };
    window.addEventListener("pageshow", onShow);
    return () => window.removeEventListener("pageshow", onShow);
  }, []);

  async function start() {
    setBusy(true);
    setFailed(false);
    try {
      await onStart();
    } catch {
      // No Web Crypto or storage: say so rather than leave the button dead.
      setFailed(true);
      setBusy(false);
    }
  }

  return (
    <section aria-labelledby="sign-in-title" className="flex flex-col gap-5">
      <div className="flex flex-col gap-2">
        <h2
          className="text-2xl font-semibold tracking-tight"
          id="sign-in-title"
        >
          Sign in to Barrels Parking
        </h2>
        <p className="text-pwa-muted text-base">
          Sign in with your Barrels account. You will come back here when you
          are done.
        </p>
      </div>

      {notice ? (
        <p className="bg-pwa-surface rounded-lg p-3 text-base" role="status">
          {notice}
        </p>
      ) : null}

      {problem || failed ? (
        <p
          className="bg-pwa-surface text-pwa-bad rounded-lg p-3 text-base"
          role="alert"
        >
          {problem
            ? problemMessage(problem)
            : "This phone cannot start the sign-in. Update your browser and try again."}
        </p>
      ) : null}

      {problem?.kind === "no-access" ? (
        <AskToJoin app="carpark" authUrl={env.AUTH_URL} />
      ) : null}

      <button
        className={BUTTON}
        disabled={busy || !online}
        onClick={() => void start()}
        type="button"
      >
        {busy ? "Opening…" : "Sign in with Barrels"}
      </button>
    </section>
  );
}
