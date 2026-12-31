"use client";
import type {
  AccessBlocker,
  ActivationLink,
  UserPublic,
} from "@barrelsgd/api-client";
import {
  useAuthGetOnboardingStatus,
  useAuthIssueActivation,
  useAuthRevokeActivation,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import Link from "next/link";
import { useId, useRef, useState } from "react";
import { toast } from "sonner";
import { reportError } from "@/lib/report-error";
import { AdminAccountActions } from "./admin-account-actions";
import { OneChangeAtATime, useOneChange } from "./one-change";
import {
  isStepUpRequired,
  linkNotShownMessage,
  notMadeMessage,
  STEP_UP_AGAIN_MESSAGE,
} from "./superuser-action-error";
import { useStepUpRetry } from "./use-step-up-retry";

const reasons: Record<AccessBlocker, string> = {
  inactive: "Account is disabled. Review this before enabling access.",
  password_setup: "Give the person an activation link to set their password.",
  staff_approval: "Staff approval is still required.",
  cms_grant: "Choose Writer or Publisher under CMS access.",
  mfa_enrolment:
    "Ask the person to set up two-step verification and save recovery codes in account security.",
};

export function AccountActivation({
  user,
  open,
}: {
  user: Pick<UserPublic, "id" | "email"> &
    Partial<Pick<UserPublic, "is_superuser">>;
  open: boolean;
}) {
  const actor = useSessionUser();
  return actor?.is_superuser && open ? (
    <OneChangeAtATime>
      {/* The identity check and the reason are given for one person at one address. */}
      <ActivationDetails key={`${user.id} ${user.email}`} user={user} />
    </OneChangeAtATime>
  ) : null;
}

function ActivationDetails({
  user,
}: {
  user: Pick<UserPublic, "id" | "email"> &
    Partial<Pick<UserPublic, "is_superuser">>;
}) {
  const fieldId = useId();
  const status = useAuthGetOnboardingStatus({ path: { user_id: user.id } });
  // The link stays in this panel only: the query library drops its answer at once.
  const issue = useAuthIssueActivation({ mutation: { gcTime: 0 } });
  const revoke = useAuthRevokeActivation();
  const section = useRef<HTMLElement>(null);
  const stepUp = useStepUpRetry(section);
  const [confirmed, setConfirmed] = useState(false);
  const [link, setLink] = useState<ActivationLink | null>(null);
  const [error, setError] = useState<string | null>(null);
  // Locked while a link is made or waits for its code: what is shown is what is sent.
  const { locked, start } = useOneChange();
  // Switched off, or deleted by its owner: the API refuses to activate either.
  const inactive = Boolean(
    status.data?.apps.some((app) => app.blockers.includes("inactive"))
  );
  function sayFailed(message: string) {
    if (stepUp.isGone()) toast.error(`${user.email}: ${message}`);
    else setError(message);
  }
  async function generate(afterStepUp = false) {
    setError(null);
    try {
      const result = await issue.mutateAsync({
        path: { user_id: user.id },
        body: { identity_confirmed: confirmed },
      });
      if (stepUp.isGone()) toast.info(linkNotShownMessage(user.email));
      else setLink(result);
      issue.reset();
      await status.refetch();
    } catch (caught) {
      // Issuing a link needs a fresh two-step check (superuser-only action).
      if (isStepUpRequired(caught)) {
        const notMade = notMadeMessage(user.email);
        if (stepUp.isGone()) toast.info(notMade);
        else if (afterStepUp) setError(STEP_UP_AGAIN_MESSAGE);
        else stepUp.ask(() => generate(true), { notMade });
        return;
      }
      reportError(caught, "account-activation");
      sayFailed("Unable to issue a link. Refresh the account and try again.");
    }
  }
  async function cancel() {
    setError(null);
    try {
      await revoke.mutateAsync({ path: { user_id: user.id } });
      setLink(null);
      await status.refetch();
    } catch (caught) {
      reportError(caught, "account-activation");
      sayFailed("Unable to revoke the link. Try again.");
    }
  }
  return (
    <section
      aria-label="Account setup"
      className="flex flex-col gap-3"
      ref={section}
      tabIndex={-1}
    >
      <h3 className="text-sm font-medium">Account setup & access</h3>
      {status.isPending ? <p>Checking access…</p> : null}
      {status.isError ? (
        <p role="alert">
          Unable to check access.{" "}
          <Button
            onClick={() => status.refetch()}
            type="button"
            variant="outline"
          >
            Retry
          </Button>
        </p>
      ) : null}
      {status.data ? (
        <>
          <p className="text-muted-foreground text-sm">
            Email: {status.data.email_verified ? "verified" : "not verified"}.
            Activation does not verify the mailbox.
          </p>
          {inactive ? null : (
            <AdminAccountActions status={status.data} user={user} />
          )}
          {status.data.apps.map((app) => (
            <div key={app.app}>
              <p className="text-sm font-medium">
                {app.label}:{" "}
                {app.available ? "Ready to sign in" : "Setup needed"}
              </p>
              {app.requires_mfa_sign_in ? (
                <p className="text-muted-foreground text-sm">
                  The person must verify their authenticator or a recovery code
                  when signing in.
                </p>
              ) : null}
              {app.blockers.map((reason) => (
                <p className="text-muted-foreground text-sm" key={reason}>
                  {reasons[reason]}
                </p>
              ))}
              {app.blockers.includes("staff_approval") && !inactive ? (
                <p className="text-sm">
                  <Link
                    className="text-primary underline underline-offset-3"
                    href={`/users?approve=${encodeURIComponent(user.id)}`}
                  >
                    Open Users
                  </Link>{" "}
                  to approve this account and choose its department, grade and
                  roles.
                </p>
              ) : null}
            </div>
          ))}
          {status.data.can_issue_activation ? (
            <>
              <label className="flex items-start gap-2 text-sm">
                <input
                  checked={confirmed}
                  disabled={locked}
                  onChange={(event) => setConfirmed(event.target.checked)}
                  type="checkbox"
                />
                I have verified this person's identity and will give the link
                directly to them.
              </label>
              <p className="text-muted-foreground text-sm">
                The link expires in 30 minutes. Using it replaces their password
                and signs out existing sessions. It does not grant app access.
              </p>
              <Button
                disabled={!confirmed || locked}
                onClick={() => start(() => generate())}
                type="button"
                variant="outline"
              >
                {status.data.activation_pending
                  ? "Replace activation link"
                  : "Create activation link"}
              </Button>
            </>
          ) : null}
          {status.data.activation_pending ? (
            <Button
              disabled={locked}
              onClick={() => start(cancel)}
              type="button"
              variant="outline"
            >
              Revoke activation link
            </Button>
          ) : null}
        </>
      ) : null}
      {link ? (
        <div className="space-y-2">
          <label className="text-sm" htmlFor={`${fieldId}-activation-link`}>
            Copy this private activation link
          </label>
          <Input
            autoComplete="off"
            id={`${fieldId}-activation-link`}
            onFocus={(event) => event.target.select()}
            readOnly
            value={link.activation_url}
          />
          <p className="text-muted-foreground text-sm">
            Expires {new Date(link.expires_at).toLocaleString()}. Closing this
            panel hides the link; you can issue a replacement.
          </p>
        </div>
      ) : null}
      {stepUp.prompt}
      {error ? <p role="alert">{error}</p> : null}
    </section>
  );
}
