"use client";
import { useState } from "react";
import { useConfirmGate } from "@/components/confirm-gate";
import { errorBoxClass, primaryButtonClass } from "@/components/form-styles";
import { PasswordField } from "@/components/password-field";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";
import { changeAccountPassword } from "../actions";

/**
 * Change the password (#3083). There is no "current password" box: when the API
 * wants proof it shows "Confirm it's you" on this page, then goes on with the new
 * password already typed. This device stays signed in; every other one ends.
 */
export function ChangePasswordForm({ twoStep }: { readonly twoStep: boolean }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const hydrated = useHydrated();
  // Only an account with a password reaches this form.
  const { gate, run } = useConfirmGate({ hasPassword: true, twoStep });

  if (changed) {
    return (
      <div
        className="border-border bg-muted max-w-md rounded-lg border px-5 py-4 text-sm leading-6"
        role="status"
      >
        <p className="text-foreground font-medium">Password changed</p>
        <p className="text-muted-foreground mt-1">
          You're still signed in here. Every other device was signed out.
        </p>
      </div>
    );
  }

  return (
    <div className="max-w-md space-y-5">
      {gate}
      <form
        className="space-y-5"
        onSubmit={async (event) => {
          event.preventDefault();
          const next = String(
            new FormData(event.currentTarget).get("new_password") ?? ""
          );
          setBusy(true);
          setError("");
          try {
            await run(
              () => changeAccountPassword(next),
              (result) => {
                if (result.status === "ok") setChanged(true);
                else setError(result.message);
              },
              (caught) => {
                reportError(caught, "account-security-password");
                setError("Password change failed. Try again.");
              }
            );
          } finally {
            setBusy(false);
          }
        }}
      >
        {error ? (
          <div className={errorBoxClass} role="alert">
            {error}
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
        <button
          className={primaryButtonClass}
          disabled={busy || !hydrated}
          type="submit"
        >
          {busy ? "Changing…" : "Change password"}
        </button>
      </form>
    </div>
  );
}
