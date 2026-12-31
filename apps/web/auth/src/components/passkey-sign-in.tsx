"use client";

import { useEffect, useRef, useState } from "react";
import {
  beginPasskeySignIn,
  finishPasskeySignIn,
} from "@/app/passkeys/actions";
import {
  inputClass,
  labelClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { captureClientException } from "@/lib/client-error-monitor";
import {
  endsAutofillQuietly,
  isCancelledCeremony,
  loadWebAuthn,
  requestOptions,
} from "@/lib/passkey-browser";
import type { PasskeyOptions } from "@/lib/passkey-types";
import { PASSKEY_SIGN_IN_FAILED } from "@/lib/passkey-types";

interface PasskeySignInProps {
  /** Ask who is signing in when a session already exists. */
  readonly askWhenSignedIn?: boolean;
  readonly returnTo: string | null;
}

/**
 * "Sign in with a passkey". It renders nothing until the browser can do
 * passkeys and the API accepts a sign-in ceremony (the flag is on), so an
 * unsupported browser, or a page without scripts, sees only the email form.
 *
 * Where the browser supports it, the email box also offers the passkey in its
 * autofill list (conditional UI, `autocomplete="username webauthn"` on the
 * email input). A cancelled or timed-out ceremony ends quietly, and so does an
 * autofill offer the browser refuses, because nobody asked for it; any other
 * failure says so in plain words and the email code stays the way in.
 */
export function PasskeySignIn({
  askWhenSignedIn = false,
  returnTo,
}: PasskeySignInProps) {
  const [ready, setReady] = useState(false);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState<string | null>(null);
  // Set when the API says the account also needs an authenticator code.
  const [needsCode, setNeedsCode] = useState(false);
  const [code, setCode] = useState("");
  // Both ceremonies share one server-side token, so only the newest may finish.
  // The button clears this before it starts its own ceremony (#3360).
  const conditionalCurrent = useRef(true);
  const rootRef = useRef<HTMLDivElement>(null);

  // The button sits behind "More ways to sign in", but the email box can start a
  // passkey while that is closed: open it, so the answer is not said out of sight.
  useEffect(() => {
    if (!(notice || needsCode)) return;
    const closed = rootRef.current?.closest("details:not([open])");
    closed?.setAttribute("open", "");
  }, [notice, needsCode]);

  useEffect(() => {
    let active = true;

    async function startConditional(
      webauthn: Awaited<ReturnType<typeof loadWebAuthn>>,
      options: PasskeyOptions
    ) {
      try {
        const credential = await webauthn.startAuthentication({
          optionsJSON: requestOptions(options),
          useBrowserAutofill: true,
        });
        if (!(active && conditionalCurrent.current)) return;
        const result = await finishPasskeySignIn(credential, {
          askWhenSignedIn,
          returnTo,
        });
        if (active && conditionalCurrent.current && !result.ok) {
          setNotice(result.error);
          if (result.needsCode) setNeedsCode(true);
        }
      } catch (error) {
        if (
          active &&
          conditionalCurrent.current &&
          !endsAutofillQuietly(error)
        ) {
          captureClientException(error);
          setNotice(PASSKEY_SIGN_IN_FAILED);
        }
      }
    }

    async function setUp() {
      const webauthn = await loadWebAuthn();
      if (!webauthn.browserSupportsWebAuthn()) return;
      const autofill = await webauthn.browserSupportsWebAuthnAutofill();
      const started = await beginPasskeySignIn({ askWhenSignedIn, returnTo });
      if (!(active && started.ok)) return;
      setReady(true);
      if (autofill) await startConditional(webauthn, started.options);
    }

    setUp().catch((error: unknown) => {
      if (active) captureClientException(error);
    });
    return () => {
      active = false;
    };
  }, [askWhenSignedIn, returnTo]);

  async function signInWithButton() {
    // The browser drops the autofill ceremony when this one starts; make sure
    // its late answer is never sent with the replaced token.
    conditionalCurrent.current = false;
    setBusy(true);
    setNotice(null);
    try {
      const webauthn = await loadWebAuthn();
      const started = await beginPasskeySignIn({ askWhenSignedIn, returnTo });
      if (!started.ok) {
        setNotice(PASSKEY_SIGN_IN_FAILED);
        return;
      }
      const credential = await webauthn.startAuthentication({
        optionsJSON: requestOptions(started.options),
      });
      const result = await finishPasskeySignIn(credential, {
        askWhenSignedIn,
        returnTo,
        totpCode: code,
      });
      if (!result.ok) {
        setNotice(result.error);
        if (result.needsCode) setNeedsCode(true);
      }
    } catch (error) {
      if (!isCancelledCeremony(error)) {
        captureClientException(error);
        setNotice(PASSKEY_SIGN_IN_FAILED);
      }
    } finally {
      setBusy(false);
    }
  }

  if (!ready) return null;

  return (
    <div className="space-y-2" ref={rootRef}>
      {needsCode ? (
        <div className="space-y-2">
          <label className={labelClass} htmlFor="passkey-totp-code">
            Authenticator or recovery code
          </label>
          <input
            autoComplete="one-time-code"
            className={inputClass}
            id="passkey-totp-code"
            maxLength={64}
            onChange={(event) => setCode(event.target.value)}
            spellCheck={false}
            value={code}
          />
        </div>
      ) : null}
      <button
        className={secondaryButtonClass}
        disabled={busy}
        onClick={signInWithButton}
        type="button"
      >
        {busy ? "Waiting for your passkey…" : "Sign in with a passkey"}
      </button>
      {notice ? (
        <p
          aria-live="polite"
          className="text-muted-foreground text-sm"
          role="status"
        >
          {notice}
        </p>
      ) : null}
    </div>
  );
}
