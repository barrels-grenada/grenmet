"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Checkbox } from "@barrelsgd/ui/components/ui/checkbox";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { useId } from "react";
import type { SendController, SendTarget } from "./eregister-send";
import { describeSends } from "./eregister-send";
import { inBothTimes } from "./eregister-time";

const CONFIRM_TEXT: Record<SendTarget, string> = {
  email: "Email this observation to the configured distribution list?",
  wis2: "Queue this observation for WIS2 publication through wis2box?",
};

/** Must match STATEMENT in apps/api/fastapi/src/eregister/recorded_only.py. */
const STATEMENT = "The old system did not send this hour";

/** An hour from before sending was switched on goes only after this is ticked. */
function StatementCheck({
  observedAt,
  send,
  station,
}: {
  observedAt: string;
  send: SendController;
  station: string;
}) {
  const statementId = useId();
  return (
    <div className="flex w-full flex-col gap-2">
      <p role="alert">
        This hour is from before sending was switched on, so the old system may
        have reported it. Sending it again would be a second report.
      </p>
      <p className="font-medium" data-testid="statement-hour">
        Station {station}: {inBothTimes(observedAt)}
      </p>
      <div className="flex items-center gap-2">
        <Checkbox
          checked={send.stated}
          disabled={send.pending !== null}
          id={statementId}
          onCheckedChange={(checked) => send.setStated(checked === true)}
        />
        <Label htmlFor={statementId}>{STATEMENT}</Label>
      </div>
    </div>
  );
}

/** The confirmation, error and history of a send by hand. */
export function SendStatus({
  observedAt,
  send,
  station,
}: {
  observedAt: string;
  send: SendController;
  station: string;
}) {
  const summary = describeSends(send.history);
  let confirmLabel = send.repeat ? "Send again" : "Confirm";
  if (send.pending !== null) confirmLabel = "Sending…";
  return (
    <div className="flex flex-col gap-2 text-xs">
      {send.confirming && (
        <fieldset
          aria-label="Confirm send"
          className="border-border border-l-primary bg-card flex flex-wrap items-center gap-3 rounded-md border border-l-4 px-3 py-2"
        >
          <p>
            {send.repeat
              ? "This observation was already sent to this target. Send it again?"
              : CONFIRM_TEXT[send.confirming]}
          </p>
          {send.needsStatement && (
            <StatementCheck
              observedAt={observedAt}
              send={send}
              station={station}
            />
          )}
          <Button
            disabled={
              send.pending !== null || (send.needsStatement && !send.stated)
            }
            onClick={send.confirm}
            size="sm"
            type="button"
          >
            {confirmLabel}
          </Button>
          <Button
            disabled={send.pending !== null}
            onClick={send.cancel}
            size="sm"
            type="button"
            variant="outline"
          >
            Cancel
          </Button>
        </fieldset>
      )}
      {send.error && (
        <p className="text-destructive" role="alert">
          {send.error}
        </p>
      )}
      {summary && (
        <p className="text-muted-foreground" role="status">
          {summary}
        </p>
      )}
    </div>
  );
}
