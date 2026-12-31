"use client";
import { useState } from "react";
import { useConfirmGate } from "@/components/confirm-gate";
import { errorBoxClass, primaryButtonClass } from "@/components/form-styles";
import { usePageAccount } from "@/components/page-account";
import { PasswordField } from "@/components/password-field";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";
import { changeAccountPassword } from "../actions";

function readPassword(form: HTMLFormElement): string {
  return String(new FormData(form).get("new_password") ?? "");
}

/**
 * Change the password (#3083). There is no "current password" box: when the API
 * wants proof it shows "Confirm it's you" on this page, then goes on with the new
 * password in the field, checked and taken when the confirmation is sent. This device
 * stays signed in; every other one ends.
 */
export function ChangePasswordForm({ twoStep }: { readonly twoStep: boolean }) {
  const account = usePageAccount();
  const [error, setError] = useState("");
  const [changed, setChanged] = useState(false);
  const hydrated = useHydrated();
  // Only an account with a password reaches this form.
  const { checking, gate, locked, run, running } = useConfirmGate({
    hasPassword: true,
    twoStep,
  });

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
        method="post"
        onSubmit={async (event) => {
          event.preventDefault();
          const form = event.currentTarget;
          let password = readPassword(form);
          setError("");
          await run(
            () => changeAccountPassword(password, account),
            (result) => {
              if (result.status === "ok") setChanged(true);
              else setError(result.message);
            },
            (caught) => {
              reportError(caught, "account-security-password");
              setError("Password change failed. Try again.");
            },
            {
              // The field can be edited while the box is open, and is locked from here.
              beforeCheck: () => {
                if (!form.reportValidity()) return false;
                password = readPassword(form);
                return true;
              },
              // The person left the page: only the report is still of use.
              onLateFailure: (caught) => {
                if (caught) reportError(caught, "account-security-password");
              },
            }
          );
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
          readOnly={checking || running}
          showStrength
        />
        <button
          className={primaryButtonClass}
          disabled={locked || !hydrated}
          type="submit"
        >
          {running ? "Changing…" : "Change password"}
        </button>
      </form>
    </div>
  );
}
