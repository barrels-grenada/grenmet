import { AskToJoin } from "@barrelsgd/pwa-kit/components/ask-to-join";
import { useState } from "react";
import { APP_NAME } from "@/app-name";
import { env } from "@/env";
import type { Problem } from "@/organiser/errors";
import { problemMessage } from "@/organiser/errors";
import {
  ALERT,
  BUTTON_PRIMARY,
  BUTTON_SECONDARY,
  NOTE,
  PAGE,
} from "@/organiser/styles";

interface SignInScreenProps {
  /** A line explaining why the person is here, for example a session that ended. */
  readonly notice: string | null;
  /** Starts the round trip to auth.barrels.gd (ADR-0086). */
  readonly onStart: () => Promise<void>;
  readonly problem?: Problem | null;
}

/**
 * Sign-in for organisers: one button that goes to auth.barrels.gd, where the
 * emailed code and the authenticator code are asked for. Sessions last while
 * this tab is open.
 */
export function SignInScreen({ notice, onStart, problem }: SignInScreenProps) {
  const [busy, setBusy] = useState(false);
  const [failed, setFailed] = useState(false);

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
    <main className={PAGE}>
      <header className="flex flex-col gap-2">
        <h1 className="text-2xl font-semibold tracking-tight">
          {APP_NAME} organiser
        </h1>
        <p className="text-px-muted text-base">
          Sign in with your Barrels account. You will come back here when you
          are done. Organisers also need their authenticator app.
        </p>
      </header>

      {notice ? (
        <p className={NOTE} role="status">
          {notice}
        </p>
      ) : null}

      {problem || failed ? (
        <p className={ALERT} role="alert">
          {problem
            ? problemMessage(problem)
            : "This browser cannot start the sign-in. Update it and try again."}
        </p>
      ) : null}

      {problem?.kind === "not-set-up" ? (
        <AskToJoin
          app="ticketing"
          authUrl={env.VITE_AUTH_URL}
          className={`${BUTTON_SECONDARY} flex items-center justify-center`}
        />
      ) : null}

      <button
        className={BUTTON_PRIMARY}
        disabled={busy}
        onClick={() => {
          // start() shows its own failure.
          void start();
        }}
        type="button"
      >
        {busy ? "Opening…" : "Sign in with Barrels"}
      </button>
    </main>
  );
}
