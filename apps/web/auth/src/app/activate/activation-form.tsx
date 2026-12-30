"use client";
import type { Route } from "next";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { AuthColumns, AuthHeading } from "@/components/auth-columns";
import {
  errorBoxClass,
  primaryButtonClass,
  secondaryButtonClass,
} from "@/components/form-styles";
import { PasswordField } from "@/components/password-field";
import { INVITED_START } from "@/lib/invited";
import {
  MIN_PASSWORD_LENGTH,
  SETUP_PASSWORD_LENGTH,
} from "@/lib/password-strength";
import { SIGN_IN_HREF, signInPath } from "@/lib/sign-in-links";
import { activateAccount } from "./actions";

// The link's fragment says which flow issued it. Staff activation keeps its own wording.
type LinkPurpose = "staff-activation" | "sign-in-setup";

const COPY: Record<
  LinkPurpose,
  {
    intro: string;
    button: string;
    busy: string;
    done: string;
    minLength: number;
    missing: string;
    signIn: Route;
  }
> = {
  "staff-activation": {
    intro:
      "Your administrator has confirmed your identity. Keep this work account separate from your personal account. No email inbox is needed for this step.",
    button: "Activate account",
    busy: "Activating…",
    done: "Your account is ready",
    minLength: MIN_PASSWORD_LENGTH,
    missing:
      "Open the complete activation link your administrator gave you. If it expired, ask for a new one.",
    signIn: SIGN_IN_HREF,
  },
  "sign-in-setup": {
    intro:
      "The person who helps you confirmed that this is you. Only you see what you choose. This works once, for 24 hours.",
    button: "Save password",
    busy: "Saving…",
    done: "Password saved",
    minLength: SETUP_PASSWORD_LENGTH,
    missing:
      "Scan the code again, or open the complete link you were given. If it has ended, ask for a new one.",
    // On to "You're set": where they work and what they can open.
    signIn: signInPath("/", {
      ask: true,
      method: "password",
      returnTo: INVITED_START,
    }),
  },
};

function purposeFrom(fragment: URLSearchParams): LinkPurpose {
  return fragment.get("purpose") === "sign-in-setup"
    ? "sign-in-setup"
    : "staff-activation";
}

export function ActivationForm() {
  const [token, setToken] = useState<string | null>(null);
  const [purpose, setPurpose] = useState<LinkPurpose>("staff-activation");
  const [state, action, pending] = useActionState(activateAccount, {
    message: "",
    done: false,
  });
  const readFragment = useRef(false);
  useEffect(() => {
    if (readFragment.current) return;
    readFragment.current = true;
    const fragment = new URLSearchParams(window.location.hash.slice(1));
    const secret = fragment.get("token") ?? "";
    setPurpose(purposeFrom(fragment));
    setToken(secret);
    // Keep the secret out of requests, referrers, browser history and later screenshots.
    if (window.location.hash)
      window.history.replaceState(null, "", window.location.pathname);
  }, []);
  const copy = COPY[purpose];
  if (token === null) {
    return <p role="status">Opening your link…</p>;
  }
  if (!token) {
    return (
      <AuthColumns
        intro={
          <AuthHeading title="This link is not complete">
            <span role="alert">{copy.missing}</span>
          </AuthHeading>
        }
      >
        <Link className={secondaryButtonClass} href={SIGN_IN_HREF}>
          Back to sign in
        </Link>
      </AuthColumns>
    );
  }
  if (state.done) {
    return (
      <AuthColumns
        intro={
          <AuthHeading title={copy.done}>
            <span role="status">
              Now sign in with your email address and your new password. You do
              not need a mailbox for it.
            </span>
          </AuthHeading>
        }
      >
        <Link className={primaryButtonClass} href={copy.signIn}>
          Sign in
        </Link>
      </AuthColumns>
    );
  }
  return (
    <AuthColumns
      intro={
        <AuthHeading title="Choose your password">{copy.intro}</AuthHeading>
      }
    >
      <form action={action} className="space-y-5">
        <input name="token" type="hidden" value={token} />
        <input name="purpose" type="hidden" value={purpose} />
        {state.message ? (
          <p className={errorBoxClass} role="alert">
            {state.message}
          </p>
        ) : null}
        <PasswordField
          autoComplete="new-password"
          id="password"
          label="Your password"
          minLength={copy.minLength}
          name="password"
          showStrength
        />
        <p className="text-muted-foreground text-body">
          At least {copy.minLength} characters. A few words together works well.
        </p>
        <button className={primaryButtonClass} disabled={pending} type="submit">
          {pending ? copy.busy : copy.button}
        </button>
      </form>
    </AuthColumns>
  );
}
