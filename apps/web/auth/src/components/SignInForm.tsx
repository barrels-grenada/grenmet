"use client";

import type { Route } from "next";
import Link from "next/link";
import { useActionState, useEffect, useRef, useState } from "react";
import { signInAction } from "@/app/actions";
import { initialSignInState } from "@/app/actions-types";
import { AgreementLine } from "@/components/agreement-line";
import { AskWhenSignedInField } from "@/components/ask-when-signed-in";
import { CodeField } from "@/components/code-field";
import {
  errorBoxClass,
  inlineLinkClass,
  inputClass,
  labelClass,
  primaryButtonClass,
  quietActionClass,
  textLinkClass,
} from "@/components/form-styles";
import { OrDivider } from "@/components/or-divider";
import { PasswordField } from "@/components/password-field";
import { GoogleSignInLink } from "@/components/sign-in-options";
import { RESTORE_PATH } from "@/lib/closed-account";
import { SIGN_IN_HREF, signInPath } from "@/lib/sign-in-links";

interface SignInFormProps {
  appName: string | null;
  /** Ask who is signing in when a session already exists. */
  askWhenSignedIn?: boolean;
  /**
   * Where "Email me a code instead" goes. Null hides the link. A reauthentication
   * step passes a link that keeps `reauth` (#3080).
   */
  codeHref: Route | null;
  /** Filled in for a person who has just proven the address. */
  email?: string;
  returnTo: string | null;
}

/** Password sign-in for staff who use one. The code-first form is the default. */
export function SignInForm({
  appName,
  askWhenSignedIn = false,
  codeHref,
  email = "",
  returnTo,
}: SignInFormProps) {
  const [state, formAction, pending] = useActionState(
    signInAction,
    initialSignInState
  );
  // Controlled so the password survives the form reset React applies after
  // each action — the authenticator step resubmits it.
  const [password, setPassword] = useState("");
  const needsCode = state.next === "mfa";
  const passwordRef = useRef<HTMLInputElement>(null);

  // The submit button is disabled while the request runs, which drops focus to
  // the page. After a refusal put it back in the password field so the person
  // can correct it and press Enter again. The error box is announced (role=alert).
  useEffect(() => {
    if (state.error && !needsCode) {
      passwordRef.current?.focus();
    }
  }, [state, needsCode]);

  return (
    <div className="space-y-6">
      <form action={formAction} className="space-y-5">
        <input name="returnTo" type="hidden" value={returnTo ?? ""} />
        <input name="appName" type="hidden" value={appName ?? ""} />
        <AskWhenSignedInField ask={askWhenSignedIn} />

        {state.error ? (
          <div className={errorBoxClass} role="alert">
            {state.error}
            {state.closed ? (
              <>
                {" "}
                <Link className={inlineLinkClass} href={RESTORE_PATH}>
                  Restore your account
                </Link>
              </>
            ) : null}
          </div>
        ) : null}

        {/* On the code step the credentials ride along hidden, so the page
            shows one question at a time. */}
        <div className={needsCode ? "hidden" : "space-y-5"}>
          <div className="space-y-2">
            <label className={labelClass} htmlFor="email">
              Email address
            </label>
            <input
              autoCapitalize="none"
              autoComplete="username"
              className={inputClass}
              defaultValue={state.email || email}
              id="email"
              inputMode="email"
              name="email"
              placeholder="jane@example.com"
              required
              spellCheck={false}
              type="email"
            />
          </div>

          <PasswordField
            autoComplete="current-password"
            id="password"
            inputRef={passwordRef}
            label="Password"
            labelAside={
              <Link
                className={`${textLinkClass} text-body-sm`}
                href={signInPath("/forgot-password", { returnTo })}
              >
                Forgot password?
              </Link>
            }
            name="password"
            onChange={setPassword}
            placeholder="Enter your password"
            value={password}
          />
        </div>

        {needsCode ? (
          <div className="space-y-4">
            <p className="text-muted-foreground text-sm">
              Two-step verification is on for{" "}
              <span className="text-foreground font-medium">{state.email}</span>
              . Enter the 6-digit code from your authenticator app.
            </p>
            <CodeField
              allowRecovery
              autoFocus
              id="totp_code"
              label="Authenticator code"
              name="totp_code"
            />
          </div>
        ) : null}

        <button className={primaryButtonClass} disabled={pending} type="submit">
          {pending && "Signing in…"}
          {!pending && (needsCode ? "Verify and sign in" : "Sign in")}
        </button>

        {needsCode ? (
          <p className="text-center">
            <a className={`${textLinkClass} text-body-sm`} href={SIGN_IN_HREF}>
              Use a different account
            </a>
          </p>
        ) : null}
        {!needsCode && codeHref ? (
          <p className="text-center">
            <Link className={quietActionClass} href={codeHref}>
              Email me a code instead
            </Link>
          </p>
        ) : null}
      </form>

      {needsCode ? null : (
        <>
          <OrDivider />
          <GoogleSignInLink returnTo={returnTo} />
          <AgreementLine />
        </>
      )}
    </div>
  );
}
