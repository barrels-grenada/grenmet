"use client";

import type { Route } from "next";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import {
  beginPasskeyRegistration,
  dismissPasskeyPrompt,
  finishPasskeyRegistration,
} from "@/app/passkeys/actions";
import {
  errorBoxClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { captureClientException } from "@/lib/client-error-monitor";
import {
  creationOptions,
  isCancelledCeremony,
  loadWebAuthn,
} from "@/lib/passkey-browser";
import { PASSKEY_ADD_FAILED, PASSKEY_UNAVAILABLE } from "@/lib/passkey-types";
import { signInPath } from "@/lib/sign-in-links";

interface PasskeyUpgradePromptProps {
  /** The id of the account that gets the passkey; the actions refuse any other. */
  readonly account: string;
  /** Where to go afterwards; already validated by the page. */
  readonly returnTo: Route | null;
}

type Support = "checking" | "supported" | "unsupported";

/**
 * The one-time "Use Face ID or fingerprint next time" prompt (ADR-0082). Shown
 * after an emailed-code sign-in, to an account with no passkey, on a browser
 * that can make one. Anything else goes straight on to `returnTo` and the
 * person sees no passkey UI at all.
 */
export function PasskeyUpgradePrompt({
  account,
  returnTo,
}: PasskeyUpgradePromptProps) {
  const router = useRouter();
  const destination: Route = returnTo ?? "/";
  const [support, setSupport] = useState<Support>("checking");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [recoveryCodes, setRecoveryCodes] = useState<readonly string[] | null>(
    null
  );

  useEffect(() => {
    let active = true;
    async function checkSupport() {
      const webauthn = await loadWebAuthn();
      const able =
        webauthn.browserSupportsWebAuthn() &&
        (await webauthn.platformAuthenticatorIsAvailable());
      if (!active) return;
      if (able) {
        setSupport("supported");
      } else {
        setSupport("unsupported");
        router.replace(destination);
      }
    }
    checkSupport().catch((error: unknown) => {
      if (!active) return;
      captureClientException(error);
      setSupport("unsupported");
      router.replace(destination);
    });
    return () => {
      active = false;
    };
  }, [destination, router]);

  /** Another account is signed in now: ask who it is, then come back here. */
  function askWhoIsSigningIn() {
    router.replace(
      signInPath("/", {
        ask: true,
        returnTo: signInPath("/passkeys/new", { returnTo }),
      })
    );
  }

  function startRefused(reason: "unavailable" | "failed" | "other-account") {
    if (reason === "other-account") askWhoIsSigningIn();
    else if (reason === "unavailable") setError(PASSKEY_UNAVAILABLE);
    else setError(PASSKEY_ADD_FAILED);
  }

  async function addPasskey() {
    setPending(true);
    setError(null);
    try {
      const webauthn = await loadWebAuthn();
      const started = await beginPasskeyRegistration(account);
      if (!started.ok) {
        startRefused(started.reason);
        return;
      }
      const credential = await webauthn.startRegistration({
        optionsJSON: creationOptions(started.options),
      });
      const result = await finishPasskeyRegistration(credential, account);
      if (!result.ok) {
        if (result.otherAccount) {
          askWhoIsSigningIn();
          return;
        }
        setError(result.error);
        return;
      }
      if (result.recoveryCodes.length > 0) {
        setRecoveryCodes(result.recoveryCodes);
        return;
      }
      router.replace(destination);
    } catch (error) {
      if (!isCancelledCeremony(error)) {
        captureClientException(error);
        setError(PASSKEY_ADD_FAILED);
      }
    } finally {
      setPending(false);
    }
  }

  if (support !== "supported") return null;

  if (recoveryCodes) {
    return (
      <div className="space-y-5">
        <p className="text-muted-foreground text-sm leading-6">
          Your passkey is added. Save these recovery codes somewhere safe. Each
          works once, and they are shown only now.
        </p>
        <ol className="grid grid-cols-2 gap-2 font-mono text-sm">
          {recoveryCodes.map((code) => (
            <li
              className="border-border bg-muted rounded-lg border px-3 py-2 text-center"
              key={code}
            >
              {code}
            </li>
          ))}
        </ol>
        <form action={dismissPasskeyPrompt}>
          <input name="account" type="hidden" value={account} />
          <input name="returnTo" type="hidden" value={destination} />
          <button className={primaryButtonClass} type="submit">
            I have saved them
          </button>
        </form>
      </div>
    );
  }

  return (
    <div className="space-y-5">
      <p className="text-muted-foreground text-sm leading-6">
        Sign in faster next time with Face ID, a fingerprint or your screen
        lock, instead of waiting for an email code.
      </p>
      {error ? (
        <div className={errorBoxClass} role="alert">
          {error}
        </div>
      ) : null}
      <button
        className={primaryButtonClass}
        disabled={pending}
        onClick={addPasskey}
        type="button"
      >
        {pending ? "Waiting for your device…" : "Use Face ID or fingerprint"}
      </button>
      <form action={dismissPasskeyPrompt}>
        <input name="account" type="hidden" value={account} />
        <input name="returnTo" type="hidden" value={destination} />
        <button
          className={secondaryButtonClass}
          disabled={pending}
          type="submit"
        >
          Not now
        </button>
      </form>
    </div>
  );
}
