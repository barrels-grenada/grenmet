"use client";

import { cn } from "@barrelsgd/ui/lib/utils";
import Link from "next/link";
import { useActionState } from "react";
import { resetPasswordAction } from "@/app/actions";
import { initialResetPasswordState } from "@/app/actions-types";
import { errorBoxClass, primaryButtonClass } from "@/components/form-styles";
import { PasswordField } from "@/components/password-field";
import { SignInForm } from "@/components/SignInForm";
import { signInPath } from "@/lib/sign-in-links";

function nextStep(passwordReady: boolean | null): string {
  if (passwordReady === null) {
    return "Sign in to go on. If your new password does not work yet, use a code sent to your email.";
  }
  return passwordReady
    ? "Sign in with your new password to go on."
    : "Sign in with a code sent to your email to go on.";
}

interface ResetPasswordFormProps {
  token: string;
}

export function ResetPasswordForm({ token }: ResetPasswordFormProps) {
  const [state, formAction, pending] = useActionState(
    resetPasswordAction,
    initialResetPasswordState
  );

  if (state.done) {
    const { email, passwordReady, returnTo } = state.done;
    const codeHref = signInPath("/", { ask: true, returnTo });
    return (
      <div className="space-y-5">
        <div
          className="border-border bg-muted rounded-lg border px-5 py-4 text-sm leading-6"
          role="status"
        >
          <p className="text-foreground font-medium">Password changed</p>
          <p className="text-muted-foreground mt-1">
            {nextStep(passwordReady)}
          </p>
        </div>
        {passwordReady === false ? (
          <Link className={cn(primaryButtonClass, "block")} href={codeHref}>
            Sign in
          </Link>
        ) : (
          <SignInForm
            appName={null}
            askWhenSignedIn
            codeHref={codeHref}
            email={email}
            returnTo={returnTo}
          />
        )}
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

      <PasswordField
        autoComplete="new-password"
        id="new_password"
        label="New password"
        name="new_password"
        placeholder="At least 12 characters"
        showStrength
      />

      <button className={primaryButtonClass} disabled={pending} type="submit">
        {pending ? "Saving…" : "Set new password"}
      </button>
    </form>
  );
}
