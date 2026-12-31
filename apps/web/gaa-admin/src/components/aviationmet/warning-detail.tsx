"use client";

import type { TransmissionPublic, WarningDetail } from "@barrelsgd/api-client";
import {
  aviationmetGetWarningQueryKey,
  useAviationmetCancelWarning,
  useAviationmetCheckWarning,
  useAviationmetGetWarning,
  useAviationmetIssueWarning,
} from "@barrelsgd/api-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useState } from "react";
import type { DeskAccess } from "@/lib/aviationmet/warnings";
import {
  actionErrorMessage,
  checkRule,
  errorStatus,
  formatDesk,
  issueRule,
  statusLabel,
  validateCancelReason,
} from "@/lib/aviationmet/warnings";
import { useAccountClient } from "@/lib/page-account-client";
import { useInView } from "./use-in-view";
import { useSecondPerson } from "./use-second-person";

/** "you", or first and last name. Without a name on record, the start of the id. */
export function who(
  id: string | null | undefined,
  name: string | null | undefined,
  me: string | null
): string {
  if (!id) return "";
  return id === me ? "you" : (name ?? `user ${id.slice(0, 8)}`);
}

export function timeline(
  warning: WarningDetail,
  me: string | null
): { at: string; text: string }[] {
  const rows: { at: string; text: string }[] = [
    {
      at: warning.created_at,
      text: `Drafted by ${who(warning.drafted_by, warning.drafted_by_name, me)}`,
    },
  ];
  if (warning.checked_at) {
    rows.push({
      at: warning.checked_at,
      text: `Checked by ${who(warning.checked_by, warning.checked_by_name, me)}`,
    });
  }
  if (warning.issued_at) {
    rows.push({
      at: warning.issued_at,
      text: `Issued by ${who(warning.issued_by, warning.issued_by_name, me)}${
        warning.sequence ? `, number ${warning.sequence}` : ""
      }`,
    });
  }
  if (warning.cancelled_at) {
    rows.push({
      at: warning.cancelled_at,
      text: `Cancelled by ${who(warning.cancelled_by, warning.cancelled_by_name, me)}${
        warning.cancel_reason ? `: ${warning.cancel_reason}` : ""
      }`,
    });
  }
  if (warning.status === "expired") {
    rows.push({ at: warning.valid_to, text: "Validity ended" });
  }
  return rows;
}

function resultText(item: TransmissionPublic): string {
  if (item.result === "queued") return "Queued, not confirmed sent";
  if (item.result === "failed") return "⚠ Failed to send";
  return "Sent";
}

export function TransmissionLog({ items }: { items: TransmissionPublic[] }) {
  if (items.length === 0) {
    return (
      <p className="text-muted-foreground text-sm">Nothing transmitted yet.</p>
    );
  }
  return (
    <ul aria-label="Transmission log" className="space-y-1 text-sm">
      {items.map((item) => (
        <li key={item.id}>
          <span className="font-medium">
            {item.action === "issue" ? "Issue" : "Cancel"}
          </span>{" "}
          by {item.channel.replaceAll("_", " ")} at {formatDesk(item.sent_at)}:{" "}
          {resultText(item)}
          {item.detail ? ` (${item.detail})` : ""}
        </li>
      ))}
    </ul>
  );
}

interface Headers {
  "X-Barrels-Organisation": string;
}
interface Options {
  onError: (error: unknown) => void;
  onSuccess: () => void;
}

function WarningSummary({
  me,
  warning,
  now,
}: {
  me: string | null;
  now: Date;
  warning: WarningDetail;
}) {
  return (
    <>
      <div>
        <h2 className="text-base font-medium">
          {warning.aerodrome} {warning.phenomenon.replaceAll("_", " ")}
        </h2>
        <p className="text-sm">{statusLabel(warning, now)}</p>
        <p className="text-muted-foreground text-xs">
          {formatDesk(warning.valid_from)} to {formatDesk(warning.valid_to)}
        </p>
      </div>
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
        {warning.text}
      </pre>
      {warning.cancel_text ? (
        <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
          {warning.cancel_text}
        </pre>
      ) : null}
      <div>
        <h3 className="text-sm font-medium">Timeline</h3>
        <ul className="text-sm">
          {timeline(warning, me).map((row) => (
            <li key={`${row.at}-${row.text}`}>
              {formatDesk(row.at)}: {row.text}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function ReviewControls({
  access,
  headers,
  me,
  now,
  options,
  warning,
}: {
  access: DeskAccess;
  headers: Headers;
  me: string | null;
  now: Date;
  options: Options;
  warning: WarningDetail;
}) {
  const secondPerson = useSecondPerson(headers["X-Barrels-Organisation"]);
  const check = useAviationmetCheckWarning({
    client: { client: useAccountClient() },
  });
  const issue = useAviationmetIssueWarning({
    client: { client: useAccountClient() },
  });
  const checkState = checkRule(warning, me, now, secondPerson);
  const issueState = issueRule(warning, me, now, secondPerson);
  const path = { warning_id: warning.id };
  const working = check.isPending || issue.isPending;
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {access.canCheck ? (
          <Button
            disabled={!checkState.allowed || working}
            onClick={() =>
              check.mutate(
                { body: { revision: warning.revision }, headers, path },
                options
              )
            }
            type="button"
            variant="outline"
          >
            Check
          </Button>
        ) : null}
        {access.canIssue ? (
          <Button
            disabled={!issueState.allowed || working}
            onClick={() => issue.mutate({ headers, path }, options)}
            type="button"
          >
            Issue
          </Button>
        ) : null}
      </div>
      {access.canCheck && checkState.reason ? (
        <p className="text-muted-foreground text-xs">{checkState.reason}</p>
      ) : null}
      {access.canIssue && issueState.reason ? (
        <p className="text-muted-foreground text-xs">{issueState.reason}</p>
      ) : null}
    </div>
  );
}

function CancelControls({
  headers,
  options,
  warning,
}: {
  headers: Headers;
  options: Options;
  warning: WarningDetail;
}) {
  const cancel = useAviationmetCancelWarning({
    client: { client: useAccountClient() },
  });
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState<string | null>(null);
  const [confirming, setConfirming] = useState(false);
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const problem = validateCancelReason(reason);
        setReasonError(problem);
        if (!problem) setConfirming(true);
      }}
    >
      <Label htmlFor="cancel-reason">Cancel reason</Label>
      <Textarea
        id="cancel-reason"
        maxLength={300}
        onChange={(e) => setReason(e.target.value)}
        rows={2}
        value={reason}
      />
      {reasonError ? (
        <p className="text-destructive text-xs" role="alert">
          {reasonError}
        </p>
      ) : null}
      <Button disabled={cancel.isPending} type="submit" variant="destructive">
        Cancel warning
      </Button>
      <AlertDialog onOpenChange={setConfirming} open={confirming}>
        <AlertDialogContent>
          <AlertDialogTitle>Cancel this warning?</AlertDialogTitle>
          <AlertDialogDescription>
            {warning.aerodrome} {warning.phenomenon.replaceAll("_", " ")} is
            withdrawn and a cancellation message is queued for transmission.
            This cannot be undone.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep warning</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancel.isPending}
              onClick={() =>
                cancel.mutate(
                  {
                    body: {
                      reason: reason.trim() === "" ? null : reason.trim(),
                    },
                    headers,
                    path: { warning_id: warning.id },
                  },
                  options
                )
              }
            >
              Confirm cancel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </form>
  );
}

function ActionMessage({
  conflict,
  message,
  onReload,
}: {
  conflict: boolean;
  message: string;
  onReload: () => void;
}) {
  return (
    <div className="text-destructive text-sm" role="alert">
      <p>{message}</p>
      {conflict ? (
        <Button onClick={onReload} type="button" variant="outline">
          Reload this warning
        </Button>
      ) : null}
    </div>
  );
}

export function WarningPanel({
  access,
  me,
  now,
  onChanged,
  organisationId,
  warningId,
}: {
  access: DeskAccess;
  me: string | null;
  now: Date;
  onChanged: () => void;
  organisationId: string;
  warningId: string;
}) {
  const headers = { "X-Barrels-Organisation": organisationId };
  const query = useAviationmetGetWarning(
    { headers, path: { warning_id: warningId } },
    {
      query: {
        // The organisation is a header the generated key omits; key on it.
        queryKey: [
          ...aviationmetGetWarningQueryKey({ path: { warning_id: warningId } }),
          { organisationId },
        ] as unknown as ReturnType<typeof aviationmetGetWarningQueryKey>,
        retry: false,
      },
    }
  );
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const panel = useInView(query.data !== undefined);

  if (query.isPending) {
    return <p role="status">Loading warning…</p>;
  }
  if (query.isError || !query.data) {
    return (
      <div role="alert">
        <p>This warning could not be loaded.</p>
        <Button onClick={() => query.refetch()} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  const warning = query.data;
  const canCancel =
    access.canCancel &&
    warning.status === "issued" &&
    new Date(warning.valid_to) > now;

  function reload() {
    setMessage(null);
    setConflict(false);
    query.refetch();
    onChanged();
  }
  const options: Options = {
    onError: (error) => {
      setConflict(errorStatus(error) === 409);
      setMessage(actionErrorMessage(error));
    },
    onSuccess: reload,
  };

  return (
    <section
      aria-label="Warning detail"
      className="scroll-mt-20 space-y-4"
      ref={panel}
    >
      <WarningSummary me={me} now={now} warning={warning} />
      {warning.status === "draft" || warning.status === "checked" ? (
        <ReviewControls
          access={access}
          headers={headers}
          me={me}
          now={now}
          options={options}
          warning={warning}
        />
      ) : null}
      {canCancel ? (
        <CancelControls headers={headers} options={options} warning={warning} />
      ) : null}
      {message ? (
        <ActionMessage
          conflict={conflict}
          message={message}
          onReload={reload}
        />
      ) : null}
      <div>
        <h3 className="text-sm font-medium">Transmission log</h3>
        <TransmissionLog items={warning.transmissions} />
      </div>
    </section>
  );
}
