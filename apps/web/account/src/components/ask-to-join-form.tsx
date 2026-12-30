"use client";

import { useActionState } from "react";
import type { AskToJoinState } from "@/app/organisations/join-actions";
import { askToJoinAction } from "@/app/organisations/join-actions";
import {
  errorBoxClass,
  inputClass,
  labelClass,
} from "@/components/form-styles";
import { PageAccountField } from "@/components/page-account";
import { PendingButton } from "@/components/pending-button";

const NOTHING_YET: AskToJoinState = { notice: "", organisation: "" };

const PROBLEMS: Readonly<Record<string, string>> = {
  "already-member":
    "You are already part of this organisation. Go back to your organisations.",
  failed: "That didn't work. Try again.",
  invalid: "Type the organisation's name or code, from 2 to 120 characters.",
  "too-many":
    "You have five open requests. Cancel one below before you ask again.",
  unverified:
    "Confirm your email address first, so the administrator knows it is you. Sign in once with a code sent to your email.",
  wait: "You asked many times in the last hour. Try again later.",
};

/** Names an organisation to its administrator. What was typed stays after a refusal. */
export function AskToJoinForm({
  appKey,
  email,
}: {
  readonly appKey: string | undefined;
  readonly email: string;
}) {
  const [state, action] = useActionState(askToJoinAction, NOTHING_YET);
  const problem = state.notice
    ? (PROBLEMS[state.notice] ?? PROBLEMS.failed)
    : undefined;
  return (
    <form action={action} className="max-w-md space-y-5">
      <PageAccountField />
      {appKey ? <input name="app" type="hidden" value={appKey} /> : null}
      {problem ? (
        <p className={errorBoxClass} id="join-problem" role="alert">
          {problem}
        </p>
      ) : null}
      <div className="space-y-2">
        <label className={labelClass} htmlFor="organisation">
          Organisation name or code
        </label>
        <input
          aria-describedby={
            problem ? "join-problem organisation-hint" : "organisation-hint"
          }
          aria-invalid={state.notice === "invalid" || undefined}
          autoComplete="organization"
          className={inputClass}
          defaultValue={state.organisation}
          id="organisation"
          maxLength={120}
          minLength={2}
          name="organisation"
          required
        />
        <p className="text-muted-foreground text-sm" id="organisation-hint">
          Write the full name, or the code your administrator gave you.
        </p>
      </div>
      <p className="text-muted-foreground text-sm">
        They will see your name and{" "}
        <span className="text-foreground break-words">{email}</span>. Asking
        gives no access by itself.
      </p>
      <PendingButton pendingLabel="Sending…">Send request</PendingButton>
    </form>
  );
}
