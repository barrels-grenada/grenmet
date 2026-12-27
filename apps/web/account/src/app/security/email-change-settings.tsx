"use client";

import type { FormEvent } from "react";
import { startTransition, useActionState, useRef, useState } from "react";
import { CodeField } from "@/components/code-field";
import { ConfirmItsYou } from "@/components/confirm-its-you";
import {
  errorBoxClass,
  inputClass,
  labelClass,
  noticeBoxClass,
  primaryButtonClass,
} from "@/components/form-styles";
import { PageAccountField, usePageAccount } from "@/components/page-account";
import { SettingsRow } from "@/components/settings-rows";
import { ACCOUNT_FIELD } from "@/lib/page-account";
import { initialEmailChangeState } from "@/lib/security-types";
import { useHydrated } from "@/lib/use-hydrated";
import { changeEmailAction } from "./actions";

// 44px tap target on phones; desktop keeps the compact button.
const outlineButton =
  "min-h-11 rounded-lg border border-border px-3 py-1.5 font-medium text-foreground text-sm transition hover:bg-muted disabled:opacity-50 md:min-h-0";

interface EmailChangeSettingsProps {
  /** The address the person signs in with now. It is emailed a notice once it changes. */
  readonly currentEmail: string;
  /** What "Confirm it's you" asks: a password, or for none a code emailed to the account. */
  readonly hasPassword: boolean;
  /** Two-step is on: "Confirm it's you" also asks for the app's code. */
  readonly twoStep: boolean;
}

function submitLabel(changing: boolean, codeSent: boolean): string {
  if (changing) return "Working…";
  return codeSent ? "Change email" : "Send me a code";
}

/**
 * Change the sign-in email (#3083). The person types the new address and we send a
 * code to it; the address changes only when that code is entered. When the API wants
 * proof it is them, "Confirm it's you" shows on this page (no sign-out, nothing
 * retyped) and the same step is sent again. On success this device stays signed in,
 * every other one ends and the old address is told. The action redirects, so this component has no success state.
 */
export function EmailChangeSettings({
  currentEmail,
  hasPassword,
  twoStep,
}: EmailChangeSettingsProps) {
  const account = usePageAccount();
  const [open, setOpen] = useState(false);
  const [changeState, changeAction, changing] = useActionState(
    changeEmailAction,
    initialEmailChangeState
  );
  // The refusal this person already confirmed: a later one asks again.
  const [confirmedFor, setConfirmedFor] = useState<unknown>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const hydrated = useHydrated();

  function sendAnotherCode() {
    const data = new FormData();
    data.set(ACCOUNT_FIELD, account);
    data.set("email", formRef.current?.email.value ?? "");
    startTransition(() => {
      changeAction(data);
    });
  }

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    const data = new FormData(event.currentTarget);
    startTransition(() => {
      changeAction(data);
    });
  }

  const asking = Boolean(changeState.confirm) && confirmedFor !== changeState;

  return (
    <SettingsRow
      action={
        <button
          aria-expanded={open}
          className={outlineButton}
          onClick={() => setOpen((shown) => !shown)}
          type="button"
        >
          {open ? "Close" : "Change email"}
        </button>
      }
      description={`You sign in with ${currentEmail}.`}
      title="Address you sign in with"
    >
      {open ? (
        <div className="space-y-5">
          {asking ? (
            <ConfirmItsYou
              hasPassword={hasPassword}
              message={changeState.confirm ?? ""}
              onConfirmed={() => {
                // Go on with the address already typed: nothing is retyped.
                setConfirmedFor(changeState);
                startTransition(() => formRef.current?.requestSubmit());
              }}
              twoStep={twoStep}
            />
          ) : null}
          <form
            className="space-y-5"
            method="post"
            onSubmit={submit}
            ref={formRef}
          >
            <PageAccountField />
            <p className="text-muted-foreground text-sm">
              We will email {currentEmail} to tell it the address has changed.
              Your other devices will be signed out; you stay signed in here. We
              send a code to the new address first. The address changes only
              when you enter it.
            </p>

            {changeState.error ? (
              <div className={errorBoxClass} role="alert">
                {changeState.error}
              </div>
            ) : null}

            <div className="space-y-2">
              <label className={labelClass} htmlFor="new-email">
                New email address
              </label>
              <input
                autoComplete="email"
                autoFocus
                className={inputClass}
                id="new-email"
                maxLength={254}
                name="email"
                readOnly={changeState.codeSent}
                required
                type="email"
              />
            </div>

            {changeState.codeSent ? (
              <div className="space-y-3">
                <p className={noticeBoxClass} role="status">
                  If that address can be used, we sent a 6-digit code to it.
                  Enter it below.
                </p>
                <CodeField
                  id="email_code"
                  label="6-digit code"
                  name="email_code"
                />
                <button
                  className={outlineButton}
                  disabled={!hydrated || changing}
                  onClick={sendAnotherCode}
                  type="button"
                >
                  Send a new code
                </button>
              </div>
            ) : null}

            <button
              className={primaryButtonClass}
              disabled={!hydrated || changing}
              type="submit"
            >
              {submitLabel(changing, changeState.codeSent)}
            </button>
          </form>
        </div>
      ) : null}
    </SettingsRow>
  );
}
