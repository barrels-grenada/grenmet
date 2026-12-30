"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useId } from "react";
import { decideRequestAction } from "@/app/[orgSlug]/approvals/actions";
import { decidePunchAction } from "@/app/[orgSlug]/approvals/punches/actions";
import { AccountForm } from "@/components/account-form";
import { HiddenFields, SetupMessage } from "@/components/setup-field";
import {
  NOTE_MAX,
  PUNCH_REASON_MAX,
  RULE_REASON_MIN,
} from "@/lib/approval-shared";
import type { SetupFormState } from "@/lib/setup-form-state";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";
import { useKeptForm } from "@/lib/use-kept-form";

/** `rules`: the roster rules that the approval breaks; it then needs a reason. */
export type DecisionState = SetupFormState & { rules?: string[] };

export interface RequestRef {
  instanceId: string;
  /** What the request is, for the names of the buttons. */
  label: string;
  stepId: string;
}

function requestFields({ instanceId, stepId }: RequestRef) {
  return { instance_id: instanceId, step_id: stepId };
}

/** Approve and Decline. Only the request is named; its step is read again on the server. */
export function DecisionForm({
  approveLabel,
  canApprove = true,
  canDecline,
  orgSlug,
  request,
}: {
  approveLabel: string;
  canApprove?: boolean;
  canDecline: boolean;
  orgSlug: string;
  request: RequestRef;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<DecisionState>(
    decideRequestAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  const rules = state.rules ?? [];
  return (
    <AccountForm {...form} className="grid min-w-0 gap-3" state={state}>
      <HiddenFields values={requestFields(request)} />
      {rules.length > 0 ? (
        <div className="grid max-w-xl gap-3 rounded-lg border p-3 text-sm">
          <p role="alert">{state.message}</p>
          <ul aria-label="Roster rules" className="list-disc space-y-1 pl-5">
            {rules.map((rule) => (
              <li key={rule}>{rule}</li>
            ))}
          </ul>
          <label htmlFor={`${id}-reason`}>
            Reason for approving anyway
            <Textarea
              aria-describedby={`${id}-help`}
              id={`${id}-reason`}
              maxLength={NOTE_MAX}
              minLength={RULE_REASON_MIN}
              name="rule_reason"
            />
          </label>
          <p className="text-muted-foreground" id={`${id}-help`}>
            Your name, the time, the rules and this reason are recorded.
          </p>
        </div>
      ) : null}
      <div className="flex flex-wrap gap-2">
        {canApprove ? (
          <Button
            aria-label={`${approveLabel} ${request.label}`}
            className="min-h-11"
            name="decision"
            type="submit"
            value="APPROVE"
          >
            {rules.length > 0 ? `${approveLabel} anyway` : approveLabel}
          </Button>
        ) : null}
        {canDecline ? (
          <Button
            aria-label={`Decline ${request.label}`}
            className="min-h-11"
            name="decision"
            type="submit"
            value="REJECT"
            variant="outline"
          >
            Decline
          </Button>
        ) : null}
      </div>
      {pending ? <p role="status">Saving…</p> : null}
      {rules.length > 0 ? null : <SetupMessage state={state} />}
    </AccountForm>
  );
}

/** Sends a request back to its author, who can change it and send it again. */
export function ReturnForm({
  orgSlug,
  request,
}: {
  orgSlug: string;
  request: RequestRef;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<DecisionState>(
    decideRequestAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <section aria-labelledby={`${id}-title`} className="space-y-3">
      <h2 className="text-lg font-semibold" id={`${id}-title`}>
        Return it to the author
      </h2>
      <p className="max-w-xl text-sm">
        They can change it and send it again. The approval then starts over. It
        is not declined.
      </p>
      <AccountForm {...form} className="grid max-w-xl gap-3" state={state}>
        <HiddenFields
          values={{ ...requestFields(request), decision: "RETURN" }}
        />
        <label htmlFor={`${id}-note`}>
          What should the author change?
          <Textarea
            id={`${id}-note`}
            maxLength={NOTE_MAX}
            name="note"
            required
          />
        </label>
        <div>
          <Button className="min-h-11" type="submit" variant="outline">
            {pending ? "Returning…" : "Return to author"}
          </Button>
        </div>
        <SetupMessage state={state} />
      </AccountForm>
    </section>
  );
}

/** Approve or reject one arrival or departure that somebody recorded from a phone. */
export function PunchForm({
  arrival,
  canApprove,
  canReject,
  label,
  orgSlug,
  punchId,
}: {
  arrival: boolean;
  canApprove: boolean;
  canReject: boolean;
  label: string;
  orgSlug: string;
  punchId: string;
}) {
  const id = useId();
  const { form, pending, state } = useKeptForm<SetupFormState>(
    decidePunchAction.bind(null, orgSlug),
    SETUP_FORM_IDLE
  );
  return (
    <AccountForm {...form} className="grid max-w-xl gap-3" state={state}>
      <HiddenFields values={{ punch_id: punchId }} />
      {canApprove ? (
        <div>
          <Button
            aria-label={`Approve ${label}`}
            className="min-h-11"
            name="decision"
            type="submit"
            value="APPROVE"
          >
            Approve
          </Button>
        </div>
      ) : null}
      {canReject ? (
        <details>
          <summary className="flex min-h-11 cursor-pointer items-center text-sm underline underline-offset-4">
            {canApprove ? "Reject it instead" : "Reject it"}
          </summary>
          <div className="grid gap-3 pt-2">
            <label htmlFor={`${id}-reason`}>
              Reason, which the employee can read
              <Textarea
                id={`${id}-reason`}
                maxLength={PUNCH_REASON_MAX}
                name="reason"
              />
            </label>
            {arrival ? (
              <p className="text-muted-foreground text-sm">
                Rejecting an arrival also rejects the departure that waits with
                it.
              </p>
            ) : null}
            <div>
              <Button
                aria-label={`Reject ${label}`}
                className="min-h-11"
                name="decision"
                type="submit"
                value="REJECT"
                variant="destructive"
              >
                Reject
              </Button>
            </div>
          </div>
        </details>
      ) : null}
      {pending ? <p role="status">Saving…</p> : null}
      <SetupMessage state={state} />
    </AccountForm>
  );
}
