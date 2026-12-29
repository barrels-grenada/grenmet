"use client";

import { startAuthentication } from "@simplewebauthn/browser";
import { useState } from "react";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { signInPath } from "@/lib/sign-in-links";
import {
  secondStepOptionsAction,
  secondStepRecoveryAction,
  secondStepVerifyAction,
} from "./actions";
import { SECOND_STEP_TEXT } from "./second-step-state";

type Options = Parameters<typeof startAuthentication>[0]["optionsJSON"];
type Failure = keyof typeof SECOND_STEP_TEXT;

/** A passkey, or a recovery code; on success the browser goes back to `returnTo`. */
export function SecondStepForm({
  account,
  returnTo,
}: {
  /** The id of the account that is confirming; the actions refuse any other. */
  readonly account: string;
  readonly returnTo: string;
}) {
  const [problem, setProblem] = useState<Failure | null>(null);
  const [busy, setBusy] = useState(false);
  const [code, setCode] = useState("");

  function finish(
    done: { ok: true } | { ok: false; reason: Failure | "other-account" }
  ) {
    if (done.ok) {
      window.location.assign(returnTo);
      return;
    }
    if (done.reason === "other-account") {
      // Ask who it is; `returnTo` comes back here when this step is still needed.
      window.location.assign(signInPath("/", { ask: true, returnTo }));
      return;
    }
    setProblem(done.reason);
    setBusy(false);
  }

  async function usePasskey() {
    setBusy(true);
    setProblem(null);
    try {
      const started = await secondStepOptionsAction(account);
      // Also when another tab has passed this step by now: go on to the app.
      if (!started.ok || "alreadyDone" in started) return finish(started);
      const credential = await startAuthentication({
        optionsJSON: started.options as unknown as Options,
      });
      finish(await secondStepVerifyAction({ ...credential }, account));
    } catch {
      // Cancelling the browser's passkey prompt ends here.
      finish({ ok: false, reason: "failed" });
    }
  }

  async function useRecovery(event: React.FormEvent) {
    event.preventDefault();
    setBusy(true);
    setProblem(null);
    try {
      finish(await secondStepRecoveryAction(code, account));
    } catch {
      finish({ ok: false, reason: "failed" });
    }
  }

  return (
    <div className="space-y-6">
      <button
        className={primaryButtonClass}
        disabled={busy}
        onClick={usePasskey}
        type="button"
      >
        Use your passkey
      </button>
      <form className="space-y-3" onSubmit={useRecovery}>
        <label className={labelClass} htmlFor="recovery-code">
          Or a saved recovery code
        </label>
        <input
          autoComplete="off"
          className={inputClass}
          id="recovery-code"
          onChange={(event) => setCode(event.target.value)}
          spellCheck={false}
          value={code}
        />
        <button
          className={secondaryButtonClass}
          disabled={busy || code.trim() === ""}
          type="submit"
        >
          Use recovery code
        </button>
      </form>
      <p className={problem ? errorBoxClass : undefined} role="alert">
        {problem ? SECOND_STEP_TEXT[problem] : null}
      </p>
    </div>
  );
}
