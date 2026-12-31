"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { useState } from "react";
import {
  confirmItsYouAction,
  sendConfirmCodeAction,
} from "@/app/delete-account/actions";
import { CodeField } from "@/components/code-field";
import { errorBoxClass, noticeBoxClass } from "@/components/form-styles";
import { PageAccountField, usePageAccount } from "@/components/page-account";
import { PasswordField } from "@/components/password-field";
import type { ConfirmResult } from "@/lib/delete-account";

/** The button that asked is locked now, so the focus goes to the box. */
function focusBox(box: HTMLElement | null) {
  box?.focus();
}

/**
 * "Confirm it's you" (#3083), on the page, with no sign-out. Shared by deleting the
 * account, changing the email or password, and the two-step changes. A password account
 * types its password; an account with no password asks for a 6-digit code
 * emailed to it; two-step adds the code from the app. Once the API accepts it
 * the session counts as confirmed for ten minutes and `onConfirmed` goes on
 * with what the person was doing.
 */
export function ConfirmItsYou({
  hasPassword,
  message,
  onAnswer,
  onCheck,
  onConfirmed,
  twoStep,
}: {
  readonly hasPassword: boolean;
  readonly message: string;
  /** Runs when a check has ended, whatever the answer. */
  readonly onAnswer?: () => void;
  /** Runs just before a check is sent; `false` stops it. */
  readonly onCheck?: () => boolean;
  readonly onConfirmed: () => void | Promise<void>;
  readonly twoStep: boolean;
}) {
  const account = usePageAccount();
  const [busy, setBusy] = useState(false);
  const [sent, setSent] = useState(false);
  const [error, setError] = useState("");

  async function run(
    task: () => Promise<ConfirmResult>,
    onOk: () => void | Promise<void>
  ) {
    setBusy(true);
    setError("");
    try {
      const result = await task();
      if (result.ok) await onOk();
      else setError(result.message);
    } catch {
      setError("We could not check that. Try again.");
    } finally {
      setBusy(false);
    }
  }

  return (
    <section
      aria-label="Confirm it's you"
      className={`${noticeBoxClass} space-y-4 outline-none`}
      ref={focusBox}
      tabIndex={-1}
    >
      <div className="space-y-1">
        <h2 className="text-foreground text-base font-semibold">
          Confirm it's you
        </h2>
        <p>{message}</p>
        <p className="text-muted-foreground">
          You stay signed in. This takes a moment and holds for 10 minutes.
        </p>
      </div>
      {error ? (
        <div className={errorBoxClass} role="alert">
          {error}
        </div>
      ) : null}
      {hasPassword ? null : (
        <div className="space-y-3">
          <Button
            className="min-h-11 px-5"
            disabled={busy}
            onClick={() =>
              run(
                () => sendConfirmCodeAction(account),
                () => {
                  setSent(true);
                }
              )
            }
            type="button"
            variant="outline"
          >
            {sent ? "Email me another code" : "Email me a code"}
          </Button>
          {sent ? (
            <p className="text-muted-foreground" role="status">
              We sent a 6-digit code to your email address.
            </p>
          ) : null}
        </div>
      )}
      {/* A form of its own: draw this box beside another form, not in it. */}
      <form
        className="space-y-4"
        method="post"
        onSubmit={(event) => {
          event.preventDefault();
          if (onCheck?.() === false) return;
          const data = new FormData(event.currentTarget);
          // run catches failed checks and shows the error here.
          void run(() => confirmItsYouAction(data), onConfirmed).finally(
            onAnswer
          );
        }}
      >
        <PageAccountField />
        {hasPassword ? (
          <PasswordField
            autoComplete="current-password"
            id="confirm_password"
            label="Account password"
            name="password"
          />
        ) : (
          <CodeField
            id="confirm_email_code"
            label="Code we emailed you"
            name="email_code"
          />
        )}
        {twoStep ? (
          <CodeField id="confirm_code" label="Authenticator code" name="code" />
        ) : null}
        <Button className="min-h-11 px-5" disabled={busy} type="submit">
          {busy ? "Checking…" : "Confirm it's you"}
        </Button>
      </form>
    </section>
  );
}
