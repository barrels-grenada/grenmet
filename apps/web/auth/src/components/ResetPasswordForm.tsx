"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import { useActionState, useState } from "react";
import { resetPasswordAction } from "@/app/actions";
import { initialResetPasswordState } from "@/app/actions-types";
import { CodeField } from "@/components/code-field";
import { errorBoxClass, primaryButtonClass } from "@/components/form-styles";
import { PasswordField } from "@/components/password-field";
import { SIGN_IN_HREF } from "@/lib/sign-in-links";

interface ResetPasswordFormProps {
  token: string;
}

export function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const [state, formAction, pending] = useActionState(
    resetPasswordAction,
    initialResetPasswordState
  );
  // Controlled so the password survives the form reset React applies after each
  // action: the authenticator step sends it again.
  const [password, setPassword] = useState("");
  const needsCode = state.next === "mfa";

  // Reached only when the password was saved but this account cannot sign in with
  // one yet. A reset normally signs the person in and leaves this page.
  if (state.success) {
    return (
      <div className="space-y-5">
        <div
          className="border-border bg-muted rounded-lg border px-5 py-4 text-sm leading-6"
          role="status"
        >
          <p className="text-foreground font-medium">Password updated</p>
          <p className="text-muted-foreground mt-1">
            Sign in with an emailed code.
          </p>
        </div>
        <Link className={cn(primaryButtonClass, "block")} href={SIGN_IN_HREF}>
          Sign in
        </Link>
      </div>
    );
  }

  return (
    <form action={formAction} className="space-y-5">
      <input name="token" type="hidden" value={token} />

      {state.error ? (
        <div className={errorBoxClass} role="alert">
          {state.error}
        </div>
      ) : null}

      {/* On the code step the password rides along hidden, so the page shows one
          question at a time. */}
      <div className={needsCode ? "hidden" : undefined}>
        <PasswordField
          autoComplete="new-password"
          id="new_password"
          label="New password"
          name="new_password"
          onChange={setPassword}
          placeholder="At least 12 characters"
          showStrength
          value={password}
        />
      </div>

      {needsCode ? (
        <div className="space-y-4">
          <p className="text-muted-foreground text-sm">
            Two-step verification is on for this account. Enter the 6-digit code
            from your authenticator app to finish.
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
        {pending && "Saving…"}
        {!pending &&
          (needsCode ? "Verify and sign in" : "Set password and sign in")}
      </button>
    </form>
  );
}
