"use client";

import type { TafDetail, TafPublic } from "@barrelsgd/api-client";
import {
  aviationmetGetTafQueryOptions,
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
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { useQueryClient } from "@tanstack/react-query";
import { useEffect, useState } from "react";
import { toast } from "sonner";
import type { TafAccess, TafPlace, TafPlaces } from "@/lib/aviationmet/taf";
import {
  amendRule,
  cancelRule,
  canDiscard,
  canEditDraft,
  changedText,
  checkRule,
  hasMoved,
  issuedLeadText,
  issueRule,
  notStandingReason,
  previewLeadMinutes,
  statusLabel,
  tafActionError,
  validateReason,
} from "@/lib/aviationmet/taf";
import { errorStatus, formatDesk } from "@/lib/aviationmet/warnings";
import { BACKGROUND_READ } from "@/lib/background-request";
import { useAccountClient } from "@/lib/page-account-client";
import { useReadBeforeSending } from "@/lib/read-before-sending";
import { CodingFindings } from "./coding-findings";
import { ReportCheck } from "./report-check";
import { showAnswer, useInView } from "./use-in-view";
import { useSecondPerson } from "./use-second-person";
import { who } from "./warning-detail";

/** A person who comes back to the page sees what is true now. */
export const ON_RETURN = {
  refetchOnWindowFocus: "always",
  retry: false,
} as const;

/** What a press sends, in the words of the page. */
const PRESSES = {
  amendment: {
    reading: "Reading the TAFs again before the amendment is started…",
    rule: amendRule,
  },
  cancellation: {
    reading: "Reading the TAFs again before the TAF is cancelled…",
    rule: cancelRule,
  },
} as const;
type Press = keyof typeof PRESSES;

/** Why a press ended before anything was sent. */
const NOTHING_SENT = {
  failed: "Nothing was sent: the TAFs could not be read again.",
  late: "Nothing was sent: reading the TAFs again took too long. Press again.",
  lost: "Nothing was sent: the signal went away. Press again when it is back.",
  offline: NOT_SENT,
} as const;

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
    {
      at: taf.created_at,
      text: `Drafted by ${who(taf.drafted_by, taf.drafted_by_name, me)}`,
    },
  ];
  if (taf.checked_at) {
    rows.push({
      at: taf.checked_at,
      text: `Checked by ${who(taf.checked_by, taf.checked_by_name, me)}`,
    });
  }
  if (taf.issued_at) {
    const lead = issuedLeadText(taf);
    rows.push({
      at: taf.issued_at,
      text: `Issued by ${who(taf.issued_by, taf.issued_by_name, me)}${lead ? `, ${lead}` : ""}`,
    });
  }
  return rows;
}

/** Not issued yet: the text can change, so what the coding check says is shown. */
const isOpen = (taf: TafPublic) =>
  taf.status === "draft" || taf.status === "checked";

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
          are now part of the base forecast. A group that an FM ended is left
          out. Check the wind, visibility, weather and cloud, and add what is
          still expected.
        </p>
      ) : null}
      {isOpen(taf) ? (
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
              {taf.stopped
                ? "An error stops the check and the issue. Notes are advice."
                : "Findings are advice. You can still check and issue this TAF."}
            </p>
          ) : null}
        </section>
      ) : null}
      {place === "in_force" && taf.report_check ? (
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

interface ReviewProps {
  access: TafAccess;
  headers: Headers;
  me: string | null;
  now: Date;
  onEdit: () => void;
  options: Options;
  taf: TafDetail;
}

/** Nothing is left to check or issue: the TAF it amends was replaced or cancelled. */
function LateAmendment({
  access,
  editing,
  headers,
  me,
  options,
  taf,
}: ReviewProps & { editing: boolean }) {
  const discard = useAviationmetDiscardTaf({
    client: { client: useAccountClient() },
  });
  return (
    <div className="space-y-2">
      <p className="text-sm">
        This amendment can no longer be issued: the TAF it amends no longer
        counts. The person who drafted it can discard it.
      </p>
      {access.canWrite && canDiscard(taf, me) && !editing ? (
        <Button
          disabled={discard.isPending}
          onClick={() =>
            discard.mutate({ headers, path: { taf_id: taf.id } }, options)
          }
          type="button"
          variant="outline"
        >
          Discard amendment
        </Button>
      ) : null}
    </div>
  );
}

/** Check, Issue and Discard act on the stored text, not on what the editor shows. */
function OpenTafControls(props: ReviewProps & { editing: boolean }) {
  if (props.taf.overtaken) return <LateAmendment {...props} />;
  if (!props.editing) return <ReviewControls {...props} />;
  return (
    <p className="text-muted-foreground text-xs">
      Save or close your changes first.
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
}: ReviewProps) {
  const secondPerson = useSecondPerson(headers["X-Barrels-Organisation"]);
  const check = useAviationmetCheckTaf({
    client: { client: useAccountClient() },
  });
  const issue = useAviationmetIssueTaf({
    client: { client: useAccountClient() },
  });
  const discard = useAviationmetDiscardTaf({
    client: { client: useAccountClient() },
  });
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
        {access.canWrite && canDiscard(taf, me) ? (
          <Button
            disabled={working}
            onClick={() => discard.mutate({ headers, path }, options)}
            type="button"
            variant="outline"
          >
            {mine ? "Discard draft" : "Discard TAF"}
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
  blocked,
  busy,
  id,
  label,
  onSubmit,
  variant,
}: {
  action: string;
  /** Why it cannot be sent now; the typed reason stays. */
  blocked: string | null;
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
      {blocked ? (
        <p className="text-muted-foreground text-xs" id={`${id}-blocked`}>
          {blocked}
        </p>
      ) : null}
      <Button
        aria-describedby={blocked ? `${id}-blocked` : undefined}
        disabled={busy || blocked !== null}
        type="submit"
        variant={variant}
      >
        {action}
      </Button>
    </form>
  );
}

function AmendControls({
  blocked,
  busy,
  headers,
  onAmended,
  options,
  send,
  taf,
}: {
  blocked: string | null;
  busy: boolean;
  headers: Headers;
  onAmended: (id: string) => void;
  options: Options;
  send: (action: () => void) => void;
  taf: TafPublic;
}) {
  const amend = useAviationmetAmendTaf({
    client: { client: useAccountClient() },
  });
  // The API refuses it without this word, so one cancelled meanwhile stays cancelled.
  const cancelled = taf.status === "cancelled";
  return (
    <ReasonForm
      action={cancelled ? "Amend the cancelled TAF" : "Amend this TAF"}
      blocked={blocked}
      busy={busy || amend.isPending}
      id="amend-reason"
      label="Amendment reason"
      onSubmit={(reason) =>
        send(() =>
          amend.mutate(
            {
              body: cancelled ? { amends_cancelled: true, reason } : { reason },
              headers,
              path: { taf_id: taf.id },
            },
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
  blocked,
  busy,
  headers,
  options,
  send,
  taf,
}: {
  blocked: string | null;
  busy: boolean;
  headers: Headers;
  options: Options;
  send: (action: () => void) => void;
  taf: TafPublic;
}) {
  const cancel = useAviationmetCancelTaf({
    client: { client: useAccountClient() },
  });
  const [reason, setReason] = useState<string | null>(null);
  return (
    <>
      <ReasonForm
        action="Cancel TAF"
        blocked={blocked}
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
              onClick={() => {
                // The form stays, so nothing else closes this; an answer is on the page.
                setReason(null);
                send(() =>
                  cancel.mutate(
                    {
                      body: { reason: reason ?? "" },
                      headers,
                      path: { taf_id: taf.id },
                    },
                    options
                  )
                );
              }}
            >
              Confirm cancel
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </>
  );
}

/** True from the first time on: a form must not vanish with what was typed in it. */
function useOffered(offered: boolean): boolean {
  const [once, setOnce] = useState(offered);
  if (offered && !once) setOnce(true);
  return once || offered;
}

/** Reads the open TAF again while the lists say something else about it. */
function useFollowLists(
  taf: TafPublic | undefined,
  listed: TafPublic | undefined,
  headers: Headers,
  now: Date
) {
  const client = useQueryClient();
  const organisation = headers["X-Barrels-Organisation"];
  const id = taf && hasMoved(taf, listed) ? taf.id : null;
  // biome-ignore lint/correctness/useExhaustiveDependencies: `now` tries again at the next tick after a read that failed
  useEffect(() => {
    if (id === null) return;
    // prefetchQuery never rejects: `now` reads again at the next tick.
    void client.prefetchQuery({
      ...aviationmetGetTafQueryOptions({
        headers: { ...BACKGROUND_READ, "X-Barrels-Organisation": organisation },
        path: { taf_id: id },
      }),
      retry: false,
      staleTime: 0,
    });
  }, [client, id, now, organisation]);
}

export interface TafPanelProps {
  access: TafAccess;
  /** The same TAF as the lists have it, which are read again and again. */
  listed: TafPublic | undefined;
  me: string | null;
  now: Date;
  onChanged: () => void;
  onOpen: (id: string) => void;
  organisationId: string;
  places: TafPlaces;
  /** The places as they are now, straight from the API. */
  readAgain: (signal: AbortSignal) => Promise<TafPlaces>;
  renderEditor: (taf: TafPublic, done: () => void) => React.ReactNode;
  tafId: string;
}

/** So that nobody leaves in the belief that it is done. */
function StillReading({ press }: { press: Press | null }) {
  if (press === null) return null;
  return (
    <p className="text-muted-foreground text-sm" ref={showAnswer} role="status">
      {PRESSES[press].reading}
    </p>
  );
}

export function TafPanel({
  access,
  listed,
  me,
  now,
  onChanged,
  onOpen,
  organisationId,
  places,
  readAgain,
  renderEditor,
  tafId,
}: TafPanelProps) {
  const headers = { "X-Barrels-Organisation": organisationId };
  const query = useAviationmetGetTaf(
    { headers, path: { taf_id: tafId } },
    { query: ON_RETURN }
  );
  const [message, setMessage] = useState<string | null>(null);
  const [conflict, setConflict] = useState(false);
  const [editing, setEditing] = useState(false);
  const [reading, setReading] = useState<Press | null>(null);
  const readFirst = useReadBeforeSending();
  const taf = query.data;
  const panel = useInView(taf !== undefined);
  useFollowLists(taf, listed, headers, now);
  const canAmend = taf !== undefined && amendRule(taf, places);
  const canCancel = taf !== undefined && cancelRule(taf, places);
  const showAmend = useOffered(canAmend);
  const showCancel = useOffered(canCancel);

  if (query.isPending) return <p role="status">Loading TAF…</p>;
  if (!taf) {
    return (
      <div role="alert">
        <p>This TAF could not be loaded.</p>
        <Button onClick={() => query.refetch()} type="button" variant="outline">
          Try again
        </Button>
      </div>
    );
  }
  const shown = taf;
  const reason = notStandingReason(shown, places);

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
  async function send(press: Press, action: () => void) {
    const closedToast = `closed-${shown.id}`;
    // What an earlier press was told is not said about this one.
    toast.dismiss(closedToast);
    setMessage(null);
    setConflict(false);
    setReading(press);
    const read = await readFirst(readAgain);
    if (read.end === "closed") {
      // Its panel is gone, so only a toast can still say it.
      toast.error(
        `Nothing was sent: the TAF for ${shown.aerodrome} was closed before the ${press} could go out.`,
        { duration: 15_000, id: closedToast }
      );
      return;
    }
    setReading(null);
    if (read.end !== "read") {
      setMessage(NOTHING_SENT[read.end]);
      return;
    }
    const latest = read.value;
    if (PRESSES[press].rule(shown, latest)) {
      action();
      return;
    }
    if (latest === null) {
      setMessage(NOTHING_SENT.failed);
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
      <Summary me={me} now={now} place={places?.get(taf.id)} taf={taf} />
      {query.isError ? (
        <div className="flex flex-wrap items-center gap-2" role="alert">
          <p className="text-muted-foreground text-sm">
            This TAF could not be read again, so it may have changed.
          </p>
          <Button
            onClick={() => query.refetch()}
            size="sm"
            type="button"
            variant="outline"
          >
            Read this TAF again
          </Button>
        </div>
      ) : null}
      {isOpen(taf) ? (
        <OpenTafControls
          access={access}
          editing={editing}
          headers={headers}
          me={me}
          now={now}
          onEdit={() => setEditing(true)}
          options={options}
          taf={taf}
        />
      ) : null}
      {editing ? renderEditor(taf, reload) : null}
      {access.canAmend && showAmend ? (
        <AmendControls
          blocked={canAmend ? null : reason}
          busy={reading !== null}
          headers={headers}
          onAmended={(id) => {
            onChanged();
            onOpen(id);
          }}
          options={options}
          send={(action) => send("amendment", action)}
          taf={taf}
        />
      ) : null}
      {access.canCancel && showCancel ? (
        <CancelControls
          blocked={canCancel ? null : reason}
          busy={reading !== null}
          headers={headers}
          options={options}
          send={(action) => send("cancellation", action)}
          taf={taf}
        />
      ) : null}
      <StillReading press={reading} />
      {message ? (
        <div className="text-destructive text-sm" ref={showAnswer} role="alert">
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
