"use client";
import type { ActivationLink, UserPublic } from "@barrelsgd/api-client";
import {
  useAuthIssueSignInSetup,
  useAuthRevokeSignInSetup,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useEffect, useId, useRef, useState } from "react";
import { toast } from "sonner";
import { qrMatrix } from "@/lib/janitorial/qr";
import { reportError } from "@/lib/report-error";
import { hrApiErrorMessage } from "../hr/api-error";
import { QrSymbol } from "../janitorial/qr-labels";
import { OneChangeAtATime, useOneChange } from "./one-change";
import {
  isStepUpRequired,
  linkNotShownMessage,
  notMadeMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

const TRAILING_DOT = /\.$/u;
const REASON_MIN = 3;
const REASON_MAX = 500;

function statusOf(error: unknown): number | undefined {
  if (error && typeof error === "object" && "status" in error) {
    return typeof error.status === "number" ? error.status : undefined;
  }
  return undefined;
}

/** Plain-language outcome for a refused sign-in setup. Null means unexpected. */
function describeRefusal(error: unknown): string | null {
  const status = statusOf(error);
  const detail = hrApiErrorMessage(error);
  if (status === 403 && detail.includes("mfa_enrolment_required")) {
    return "Set up two-step verification in your account security first. Managing sign-in needs it.";
  }
  if (status === 403 && detail.includes("Sign in again")) {
    return "Sign in again with your authenticator or a recovery code, then retry.";
  }
  if (status === 403 && detail.includes("superuser")) {
    return "Only a superuser can set up sign-in for this account.";
  }
  if (status === 403) {
    return "You cannot set up sign-in for this person.";
  }
  if (status === 404) {
    return "This person is outside your management scope, or the account no longer exists.";
  }
  if (status === 400 || status === 409 || status === 422) {
    return `${detail.replace(TRAILING_DOT, "")}. Nothing was changed.`;
  }
  if (status === 429) {
    return "Too many links were issued recently. Wait a while and try again.";
  }
  return null;
}

/**
 * Lets a manager give a person a one-use, 24-hour link to choose their own
 * password, as a code to scan with their own phone. Used when email codes cannot
 * reach them, and only in person. The manager never sees
 * the password, and the link does not verify email or grant access. The link
 * is kept only in this panel's state, never in the query cache.
 */
export function SignInSetup({
  user,
  open,
}: {
  user: Pick<UserPublic, "id" | "email" | "first_name">;
  open: boolean;
}) {
  return open ? (
    <OneChangeAtATime>
      <SignInSetupDetails key={user.id} user={user} />
    </OneChangeAtATime>
  ) : null;
}

function SignInSetupDetails({
  user,
}: {
  user: Pick<UserPublic, "id" | "email" | "first_name">;
}) {
  const fieldId = useId();
  // gcTime 0: the mutation's data (the link) is dropped as soon as it is unused.
  const issue = useAuthIssueSignInSetup({ mutation: { gcTime: 0 } });
  const revoke = useAuthRevokeSignInSetup({ mutation: { gcTime: 0 } });
  const { reset: resetIssue } = issue;
  const { reset: resetRevoke } = revoke;
  const [expanded, setExpanded] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reason, setReason] = useState("");
  const [link, setLink] = useState<ActivationLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  const section = useRef<HTMLElement>(null);
  const stepUp = useStepUpRetry(section);

  // Closing the dialog unmounts this panel: clear mutation state with it.
  useEffect(
    () => () => {
      resetIssue();
      resetRevoke();
    },
    [resetIssue, resetRevoke]
  );

  const name = user.first_name?.trim() || "this person";
  const Name = user.first_name?.trim() || "This person";
  const trimmedReason = reason.trim();
  const reasonValid =
    trimmedReason.length >= REASON_MIN && trimmedReason.length <= REASON_MAX;

  // Locked while a link is made or waits for its code: what is shown is what is sent.
  const { locked, start } = useOneChange();

  function sayFailed(message: string) {
    if (stepUp.isGone()) toast.error(`${user.email}: ${message}`);
    else setError(message);
  }

  async function create(afterCode = false) {
    setError(null);
    try {
      const result = await issue.mutateAsync({
        path: { user_id: user.id },
        body: { identity_confirmed: confirmed, reason: trimmedReason },
      });
      if (stepUp.isGone()) toast.info(linkNotShownMessage(user.email));
      else setLink(result);
      resetIssue();
    } catch (caught) {
      if (isStepUpRequired(caught)) {
        const notMade = notMadeMessage(user.email);
        if (stepUp.isGone()) toast.info(notMade);
        else if (afterCode) setError(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => create(true), { notMade });
        return;
      }
      const refusal = describeRefusal(caught);
      if (refusal === null) reportError(caught, "sign-in-setup");
      sayFailed(refusal ?? "Something went wrong. Try again.");
    }
  }

  async function cancel() {
    setError(null);
    try {
      await revoke.mutateAsync({ path: { user_id: user.id } });
      setLink(null);
      toast.success("The code is cancelled");
    } catch (caught) {
      const refusal = describeRefusal(caught);
      if (refusal === null) {
        reportError(caught, "sign-in-setup");
      }
      sayFailed(refusal ?? "Unable to cancel the code. Try again.");
    }
  }

  async function copy() {
    if (!link) return;
    setError(null);
    try {
      await navigator.clipboard.writeText(link.activation_url);
      toast.success("Link copied. Only open it on the person's own device.");
    } catch {
      setError(
        "Copying did not work in this browser. Select the link and copy it by hand."
      );
    }
  }

  if (!expanded) {
    return (
      <section aria-label="Sign-in setup" className="flex flex-col gap-2">
        <Button
          onClick={() => setExpanded(true)}
          type="button"
          variant="outline"
        >
          Help this person sign in
        </Button>
      </section>
    );
  }

  return (
    <section
      aria-label="Sign-in setup"
      className="flex flex-col gap-3"
      ref={section}
      tabIndex={-1}
    >
      <h3 className="font-medium wrap-anywhere">Is {name} with you?</h3>
      <p className="text-sm">
        Only do this in person. Never for somebody who calls or sends a message.
      </p>
      <p className="text-muted-foreground text-sm">
        Use this when sign-in codes by email cannot reach them, for example when
        their work mailbox is not live yet. They scan a code with their own
        phone and choose their own password. You never see it.
      </p>
      <label className="flex items-start gap-2 text-sm">
        <input
          checked={confirmed}
          disabled={locked}
          onChange={(event) => setConfirmed(event.target.checked)}
          type="checkbox"
        />
        <span className="min-w-0 wrap-anywhere">
          {Name} is here, and I know who they are
        </span>
      </label>
      <div className="flex flex-col gap-1">
        <label className="text-sm" htmlFor={`${fieldId}-reason`}>
          Reason (kept in the audit trail)
        </label>
        <p
          className="text-muted-foreground text-xs"
          id={`${fieldId}-reason-hint`}
        >
          Use at least 10 characters when the email is verified.
        </p>
        <Input
          aria-describedby={`${fieldId}-reason-hint`}
          autoComplete="off"
          disabled={locked}
          id={`${fieldId}-reason`}
          maxLength={REASON_MAX}
          onChange={(event) => setReason(event.target.value)}
          value={reason}
        />
      </div>
      <Button
        disabled={!(confirmed && reasonValid) || locked}
        onClick={() => start(() => create())}
        type="button"
        variant="outline"
      >
        {link ? "Make a new code" : "Show the code to scan"}
      </Button>
      <p className="text-muted-foreground text-sm">
        We keep a record that you helped, and the address on the account gets a
        notice. This gives no roles and no app access.
      </p>
      {link ? (
        <div className="space-y-3">
          <div role="status">
            <h4 className="font-medium wrap-anywhere">{Name} scans this now</h4>
            <p className="text-muted-foreground text-sm">
              With the camera of their own phone. It works once, until{" "}
              {new Date(link.expires_at).toLocaleString()}.
            </p>
          </div>
          <QrSymbol
            className="mx-auto w-full max-w-64 rounded-lg"
            qr={qrMatrix(link.activation_url)}
            title={`Code that opens the set-up page on the phone of ${name}`}
          />
          <label className="text-sm" htmlFor={`${fieldId}-setup-link`}>
            No camera? Open this private link on their own device.
          </label>
          <div className="flex gap-2">
            <Input
              autoComplete="off"
              id={`${fieldId}-setup-link`}
              onFocus={(event) => event.target.select()}
              readOnly
              value={link.activation_url}
            />
            <Button onClick={copy} type="button" variant="outline">
              Copy link
            </Button>
          </div>
          <p className="text-muted-foreground text-sm">
            Closing this panel hides the code. You can make a new one.
          </p>
          <Button
            disabled={locked}
            onClick={() => start(cancel)}
            type="button"
            variant="outline"
          >
            Cancel this code
          </Button>
        </div>
      ) : null}
      {error ? <p role="alert">{error}</p> : null}
      {stepUp.prompt}
    </section>
  );
}
