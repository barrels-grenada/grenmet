"use client";

import type { TafDetail, TafPublic } from "@barrelsgd/api-client";
import {
  useAviationmetAmendTaf,
  useAviationmetCancelTaf,
  useAviationmetCheckTaf,
  useAviationmetDiscardTaf,
  useAviationmetGetTaf,
  useAviationmetIssueTaf,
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
import type { TafAccess, TafPlace, TafPlaces } from "@/lib/aviationmet/taf";
import {
  amendRule,
  cancelRule,
  canEditDraft,
  changedText,
  checkRule,
  issuedLeadText,
  issueRule,
  previewLeadMinutes,
  statusLabel,
  tafActionError,
  validateReason,
} from "@/lib/aviationmet/taf";
import { errorStatus, formatDesk } from "@/lib/aviationmet/warnings";
import { CodingFindings } from "./coding-findings";
import { ReportCheck } from "./report-check";
import { useInView } from "./use-in-view";
import { useSecondPerson } from "./use-second-person";
import { who } from "./warning-detail";

/** Reports come at least hourly, so an open desk looks again every five minutes. */
export const REPORT_REFRESH_MS = 300_000;

interface Headers {
  "X-Barrels-Organisation": string;
}
interface Options {
  onError: (error: unknown) => void;
  onSuccess: () => void;
}

export function timeline(
  taf: TafPublic,
  me: string | null
): { at: string; text: string }[] {
  const rows = [
    { at: taf.created_at, text: `Drafted by ${who(taf.drafted_by, me)}` },
  ];
  if (taf.checked_at) {
    rows.push({
      at: taf.checked_at,
      text: `Checked by ${who(taf.checked_by, me)}`,
    });
  }
  if (taf.issued_at) {
    const lead = issuedLeadText(taf);
    rows.push({
      at: taf.issued_at,
      text: `Issued by ${who(taf.issued_by, me)}${lead ? `, ${lead}` : ""}`,
    });
  }
  return rows;
}

function Summary({
  me,
  now,
  place,
  taf,
}: {
  me: string | null;
  now: Date;
  place: TafPlace | undefined;
  taf: TafDetail;
}) {
  // Once issued the text can no longer change, so its findings are no longer shown.
  const isOpen = taf.status === "draft" || taf.status === "checked";
  return (
    <>
      <div>
        <h2 className="text-base font-medium">
          {taf.message_type} {taf.aerodrome}
        </h2>
        <p className="text-sm">{statusLabel(taf, now, place)}</p>
        <p className="text-muted-foreground text-xs">
          {formatDesk(taf.valid_from)} to {formatDesk(taf.valid_to)}
        </p>
        {taf.reason ? <p className="text-sm">Reason: {taf.reason}</p> : null}
      </div>
      <section aria-label="TAF text">
        <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
          {taf.text}
        </pre>
      </section>
      {taf.changes_taken_in_at ? (
        <p className="text-sm">
          Changes that were complete at {formatDesk(taf.changes_taken_in_at)}{" "}
          are now part of the base forecast. Check its wind, visibility, weather
          and cloud.
        </p>
      ) : null}
      {isOpen ? (
        <section aria-label="Coding check" className="space-y-1">
          {taf.findings ? (
            <CodingFindings issues={taf.findings} />
          ) : (
            // During a release the page can be newer than the API.
            <p className="text-xs">
              Coding check: not available. Read the text yourself before you
              issue.
            </p>
          )}
          {taf.findings?.length ? (
            <p className="text-muted-foreground text-xs">
              Findings are advice. You can still check and issue this TAF.
            </p>
          ) : null}
        </section>
      ) : null}
      {taf.report_check ? (
        <section aria-label="Against the latest report" className="space-y-1">
          <h3 className="text-sm font-medium">Against the latest report</h3>
          <ReportCheck check={taf.report_check} />
        </section>
      ) : null}
      {taf.delta ? (
        <div>
          <h3 className="text-sm font-medium">
            Changed from the TAF it amends
          </h3>
          <p className="text-sm">{changedText(taf.delta)}</p>
        </div>
      ) : null}
      <div>
        <h3 className="text-sm font-medium">Timeline</h3>
        <ul className="text-sm">
          {timeline(taf, me).map((row) => (
            <li key={`${row.at}-${row.text}`}>
              {formatDesk(row.at)}: {row.text}
            </li>
          ))}
        </ul>
      </div>
    </>
  );
}

function LeadNotice({ amendment, lead }: { amendment: boolean; lead: number }) {
  if (amendment) {
    return (
      <p className="text-muted-foreground text-xs">
        An amendment replaces the TAF it amends once issued.
      </p>
    );
  }
  if (lead < 0) {
    return (
      <p className="text-destructive text-xs">
        Issuing now is late: validity began {Math.abs(lead)} min ago.
      </p>
    );
  }
  return (
    <p className="text-muted-foreground text-xs">
      Issuing now is {Math.floor(lead / 60)} h{" "}
      {String(lead % 60).padStart(2, "0")} min before validity.
    </p>
  );
}

function ReviewControls({
  access,
  headers,
  me,
  now,
  onEdit,
  options,
  taf,
}: {
  access: TafAccess;
  headers: Headers;
  me: string | null;
  now: Date;
  onEdit: () => void;
  options: Options;
  taf: TafPublic;
}) {
  const secondPerson = useSecondPerson(headers["X-Barrels-Organisation"]);
  const check = useAviationmetCheckTaf();
  const issue = useAviationmetIssueTaf();
  const discard = useAviationmetDiscardTaf();
  const checkState = checkRule(taf, me, now, secondPerson);
  const issueState = issueRule(taf, me, now, secondPerson);
  const path = { taf_id: taf.id };
  const working = check.isPending || issue.isPending || discard.isPending;
  const mine = canEditDraft(taf, me);
  const lead = previewLeadMinutes(taf, now);
  return (
    <div className="space-y-2">
      <div className="flex flex-wrap gap-2">
        {access.canWrite && mine ? (
          <Button onClick={onEdit} type="button" variant="outline">
            Edit draft
          </Button>
        ) : null}
        {access.canCheck && taf.status === "draft" ? (
          <Button
            disabled={!checkState.allowed || working}
            onClick={() =>
              check.mutate(
                { body: { revision: taf.revision }, headers, path },
                options
              )
            }
            type="button"
            variant="outline"
          >
            Check
          </Button>
        ) : null}
        {access.canIssue && taf.status === "checked" ? (
          <Button
            disabled={!issueState.allowed || working}
            onClick={() => issue.mutate({ headers, path }, options)}
            type="button"
          >
            Issue
          </Button>
        ) : null}
        {access.canWrite && mine ? (
          <Button
            disabled={working}
            onClick={() => discard.mutate({ headers, path }, options)}
            type="button"
            variant="outline"
          >
            Discard draft
          </Button>
        ) : null}
      </div>
      {access.canCheck && checkState.reason ? (
        <p className="text-muted-foreground text-xs">{checkState.reason}</p>
      ) : null}
      {access.canIssue && taf.status === "checked" && issueState.reason ? (
        <p className="text-muted-foreground text-xs">{issueState.reason}</p>
      ) : null}
      {access.canIssue && taf.status === "checked" && issueState.allowed ? (
        <LeadNotice amendment={taf.message_type === "AMD"} lead={lead} />
      ) : null}
    </div>
  );
}

function ReasonForm({
  action,
  busy,
  id,
  label,
  onSubmit,
  variant,
}: {
  action: string;
  busy: boolean;
  id: string;
  label: string;
  onSubmit: (reason: string) => void;
  variant: "default" | "destructive" | "outline";
}) {
  const [reason, setReason] = useState("");
  const [error, setError] = useState<string | null>(null);
  return (
    <form
      className="space-y-2"
      onSubmit={(event) => {
        event.preventDefault();
        const problem = validateReason(reason);
        setError(problem);
        if (!problem) onSubmit(reason.trim());
      }}
    >
      <Label htmlFor={id}>{label}</Label>
      <Textarea
        id={id}
        maxLength={300}
        onChange={(e) => setReason(e.target.value)}
        rows={2}
        value={reason}
      />
      {error ? (
        <p className="text-destructive text-xs" role="alert">
          {error}
        </p>
      ) : null}
      <Button disabled={busy} type="submit" variant={variant}>
        {action}
      </Button>
    </form>
  );
}

function AmendControls({
  busy,
  headers,
  onAmended,
  options,
  send,
  taf,
}: {
  busy: boolean;
  headers: Headers;
  onAmended: (id: string) => void;
  options: Options;
  send: (action: () => void) => void;
  taf: TafPublic;
}) {
  const amend = useAviationmetAmendTaf();
  return (
    <ReasonForm
      action="Amend this TAF"
      busy={busy || amend.isPending}
      id="amend-reason"
      label="Amendment reason"
      onSubmit={(reason) =>
        send(() =>
          amend.mutate(
            { body: { reason }, headers, path: { taf_id: taf.id } },
            {
              onError: options.onError,
              onSuccess: (draft) => onAmended(draft.id),
            }
          )
        )
      }
      variant="outline"
    />
  );
}

function CancelControls({
  busy,
  headers,
  options,
  send,
  taf,
}: {
  busy: boolean;
  headers: Headers;
  options: Options;
  send: (action: () => void) => void;
  taf: TafPublic;
}) {
  const cancel = useAviationmetCancelTaf();
  const [reason, setReason] = useState<string | null>(null);
  return (
    <>
      <ReasonForm
        action="Cancel TAF"
        busy={busy || cancel.isPending}
        id="cancel-reason"
        label="Cancellation reason"
        onSubmit={setReason}
        variant="destructive"
      />
      <AlertDialog
        onOpenChange={(open) => {
          if (!open) setReason(null);
        }}
        open={reason !== null}
      >
        <AlertDialogContent>
          <AlertDialogTitle>Cancel this TAF?</AlertDialogTitle>
          <AlertDialogDescription>
            {taf.aerodrome} {taf.message_type} is withdrawn and a CNL message is
            issued at once. This cannot be undone.
          </AlertDialogDescription>
          <AlertDialogFooter>
            <AlertDialogCancel>Keep TAF</AlertDialogCancel>
            <AlertDialogAction
              disabled={cancel.isPending}
              onClick={() =>
                send(() =>
                  cancel.mutate(
                    {
                      body: { reason: reason ?? "" },
                      headers,
                      path: { taf_id: taf.id },
                    },
                    options
                  )
                )
              }
            >
              Confirm cancel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** The TAFs the desk has read, and where each issued one stands. */
export interface TafView {
  places: TafPlaces;
  tafs: TafPublic[];
}

export interface TafPanelProps {
  access: TafAccess;
  me: string | null;
  now: Date;
  onChanged: () => void;
  onOpen: (id: string) => void;
  organisationId: string;
  /** The lists as they are now, or null when they cannot be read. */
  readAgain: () => Promise<TafView | null>;
  renderEditor: (taf: TafPublic, done: () => void) => React.ReactNode;
  tafId: string;
  view: TafView;
}

export function TafPanel({
  access,
  me,
  now,
  onChanged,
  onOpen,
  organisationId,
  readAgain,
  renderEditor,
  tafId,
  view,
}: TafPanelProps) {
  const headers = { "X-Barrels-Organisation": organisationId };
  const query = useAviationmetGetTaf(
    { headers, path: { taf_id: tafId } },
    { query: { refetchInterval: REPORT_REFRESH_MS, retry: false } }
  );
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reading, setReading] = useState(false);
  const panel = useInView(query.data !== undefined);

  if (query.isPending) return <p role="status">Loading TAF…</p>;
  if (query.isError || !query.data) {
    return (
      <div role="alert">
        <p>This TAF could not be loaded.</p>
        <Button onClick={() => query.refetch()} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  const taf = query.data;

  function reload() {
    setMessage(null);
    setConflict(false);
    setEditing(false);
    query.refetch();
    onChanged();
  }
  const options: Options = {
    onError: (error) => {
      setConflict(errorStatus(error) === 409);
      setMessage(tafActionError(error));
    },
    onSuccess: reload,
  };

  /** Someone else may have issued a TAF since the lists were read. */
  async function send(rule: typeof amendRule, action: () => void) {
    setReading(true);
    const latest = await readAgain();
    setReading(false);
    // The desk itself says so when the lists cannot be read.
    if (latest === null) return;
    if (rule(taf, latest.places, latest.tafs)) {
      action();
      return;
    }
    setConflict(true);
    setMessage(
      "Nothing was sent: this TAF was replaced or cancelled after you opened it."
    );
  }

  return (
    <section
      aria-label="TAF detail"
      className="scroll-mt-20 space-y-4"
      ref={panel}
    >
      <Summary me={me} now={now} place={view.places.get(taf.id)} taf={taf} />
      {taf.status === "draft" || taf.status === "checked" ? (
        <ReviewControls
          access={access}
          headers={headers}
          me={me}
          now={now}
          onEdit={() => setEditing(true)}
          options={options}
          taf={taf}
        />
      ) : null}
      {editing ? renderEditor(taf, reload) : null}
      {access.canAmend && amendRule(taf, view.places, view.tafs) ? (
        <AmendControls
          busy={reading}
          headers={headers}
          onAmended={(id) => {
            onChanged();
            onOpen(id);
          }}
          options={options}
          send={(action) => send(amendRule, action)}
          taf={taf}
        />
      ) : null}
      {access.canCancel && cancelRule(taf, view.places) ? (
        <CancelControls
          busy={reading}
          headers={headers}
          options={options}
          send={(action) => send(cancelRule, action)}
          taf={taf}
        />
      ) : null}
      {message ? (
        <div className="text-destructive text-sm" role="alert">
          <p>{message}</p>
          {conflict ? (
            <Button onClick={reload} type="button" variant="outline">
              Reload this TAF
            </Button>
          ) : null}
        </div>
      ) : null}
    </section>
  );
}
