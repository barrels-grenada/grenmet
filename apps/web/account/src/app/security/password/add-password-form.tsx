"use client";
import type { Route } from "next";
import Link from "next/link";
import { unstable_rethrow, useRouter } from "next/navigation";
import { useEffect, useState, useTransition } from "react";
import { CodeField } from "@/components/code-field";
import {
  errorBoxClass,
  noticeBoxClass,
  primaryButtonClass,
} from "@/components/form-styles";
import { usePageAccount } from "@/components/page-account";
import { PasswordField } from "@/components/password-field";
import { MIN_PASSWORD_LENGTH } from "@/lib/password-strength";
import { reportError } from "@/lib/report-error";
import { useHydrated } from "@/lib/use-hydrated";
import { addAccountPassword, sendAddPasswordCodeAction } from "../actions";

const outlineButton =
  "min-h-11 rounded-lg border border-border px-3 py-1.5 font-medium text-foreground text-sm transition hover:bg-muted disabled:opacity-50 md:min-h-0";

function codeButtonLabel(sending: boolean, sent: boolean): string {
  if (sending) return "Sending…";
  return sent ? "Send a new code" : "Email me a code";
}

/** The next step opens by itself; "back" does not return to a used form. */
function GoOn({ href }: { readonly href: Route }) {
  const router = useRouter();
  useEffect(() => router.replace(href), [href, router]);
  return (
    <p className={noticeBoxClass} role="status">
      Password added. <Link href={href}>Go on</Link>
    </p>
  );
}

interface AddPasswordFormProps {
  /** Where a new member of staff goes on; elsewhere the page says it is done. */
  readonly doneHref?: Route;
  /** The address a code is emailed to when the sign-in is older than a few minutes. */
  readonly email: string;
  readonly minLength?: number;
  /** True when this session signed in with a code a moment ago: no code is needed. */
  readonly proofFresh: boolean;
}

/**
 * Add the first password to an account that signs in with emailed codes. Right after
 * a code sign-in it is one field and one button. A session older than the API's
 * window also asks for a 6-digit code emailed to the account, on this same page.
 * The person stays signed in.
 */
export function AddPasswordForm({
  doneHref,
  email,
  minLength = MIN_PASSWORD_LENGTH,
  proofFresh,
}: AddPasswordFormProps) {
  const account = usePageAccount();
  const [needsCode, setNeedsCode] = useState(!proofFresh);
  const [codeSent, setCodeSent] = useState(false);
  const [added, setAdded] = useState(false);
  const [error, setError] = useState("");
  const [busy, startAdding] = useTransition();
  const [sending, startSending] = useTransition();
  const hydrated = useHydrated();

  if (added && doneHref) return <GoOn href={doneHref} />;
  if (added) {
    return (
      <div className="space-y-5">
        <div
          className="border-border bg-muted rounded-lg border px-5 py-4 text-sm leading-6"
          role="status"
        >
          <p className="text-foreground font-medium">Password added</p>
          <p className="text-muted-foreground mt-1">
            You can now sign in with your email and this password. You stay
            signed in here, and we emailed you a note.
          </p>
        </div>
        <Link className={primaryButtonClass} href="/security">
          Back to security
        </Link>
      </div>
    );
  }

  function requestCode() {
    setError("");
    startSending(async () => {
      try {
        const result = await sendAddPasswordCodeAction(account);
        setCodeSent(result.codeSent);
        setError(result.error ?? "");
      } catch (error) {
        // A session that ended goes to sign-in: that redirect is not a failure.
        unstable_rethrow(error);
        reportError(error, "account-security-password-code");
        setError("Unable to send a code. Try again.");
      }
    });
  }

  return (
    <form
      className="max-w-md space-y-5"
      method="post"
      onSubmit={(event) => {
        event.preventDefault();
        const data = new FormData(event.currentTarget);
        const next = String(data.get("new_password") ?? "");
        const code = String(data.get("email_code") ?? "").trim();
        if (needsCode && !code) {
          setError("Enter the 6-digit code we emailed you.");
          return;
        }
        if (next.length < minLength) {
          setError(`Use at least ${minLength} characters.`);
          return;
        }
        setError("");
        startAdding(async () => {
          try {
            const result = await addAccountPassword(
              next,
              code || undefined,
              account
            );
            if (result.status === "added") {
              setAdded(true);
            } else if (result.status === "needs_code") {
              setNeedsCode(true);
              setError(
                "For your safety, we need to check it is you. Email yourself a code."
              );
            } else {
              setError(result.error);
            }
          } catch (error) {
            unstable_rethrow(error);
            reportError(error, "account-security-add-password");
            setError("Unable to add your password. Try again.");
          }
        });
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
        minLength={minLength}
        name="new_password"
        placeholder={`At least ${minLength} characters`}
        showStrength
      />
      {needsCode ? (
        <div className="space-y-3">
          <p className="text-muted-foreground text-sm">
            We check it is you with a code we email to {email}.
          </p>
          <button
            className={outlineButton}
            disabled={!hydrated || sending}
            onClick={requestCode}
            type="button"
          >
            {codeButtonLabel(sending, codeSent)}
          </button>
          {codeSent ? (
            <>
              <p className={noticeBoxClass} role="status">
                We sent a 6-digit code to {email}. Enter it below.
              </p>
              <CodeField
                autoFocus
                id="email_code"
                label="6-digit code"
                name="email_code"
              />
            </>
          ) : null}
        </div>
      ) : null}
      <button
        className={primaryButtonClass}
        disabled={busy || !hydrated}
        type="submit"
      >
        {busy ? "Adding…" : "Add password"}
      </button>
    </form>
  );
}
