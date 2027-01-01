"use client";

import type { RegisterObservationRead } from "@barrelsgd/api-client";
import {
  eregisterAcceptRegisterObservation,
  eregisterListRegisterObservations,
  eregisterRejectRegisterObservation,
  eregisterReopenRegisterObservation,
  eregisterReviewRegisterObservation,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@barrelsgd/ui/components/ui/dialog";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useCallback, useEffect, useState } from "react";
import type { AccountClient } from "@/lib/page-account-client";
import { useAccountClient } from "@/lib/page-account-client";
import type { EregisterActionKey } from "./eregister-access";
import { useEregisterCan } from "./eregister-access";
import { BufrCheck } from "./eregister-bufr-override";
import { iwxxmStatus } from "./eregister-iwxxm";
import { RegisterReference } from "./eregister-reference";
import { isSynopRefusal } from "./eregister-refusal";
import { CodedReport, SectionCard } from "./eregister-ui";

export type QcState = RegisterObservationRead["state"];
export type QcAction = "accept" | "reject" | "reopen" | "review";
type ReviewOutcome = "reviewed" | "query";

const STATE_LABEL: Record<QcState, string> = {
  accepted: "Accepted",
  draft: "Awaiting acceptance",
  qc_pending: "Awaiting acceptance",
  rejected: "Rejected",
  superseded: "Superseded",
  historical: "Historical",
};

const STATE_VARIANT: Record<
  QcState,
  "light-success" | "light-error" | "light-warning" | "light-light"
> = {
  accepted: "light-success",
  draft: "light-warning",
  qc_pending: "light-warning",
  rejected: "light-error",
  superseded: "light-light",
  historical: "light-light",
};

const REASON_REQUIRED: Record<QcAction, boolean> = {
  accept: false,
  reject: true,
  reopen: true,
  review: false,
};

const MIN_REASON = 3;
export const PAGE_SIZE = 10;
const STATION = "78958";

const DIALOG_COPY: Record<
  QcAction,
  { confirm: string; text: string; title: string }
> = {
  accept: {
    confirm: "Accept observation",
    text: "Accepting records the observation as approved. WIS2 and email require station sending to be on. Add a note if useful.",
    title: "Accept this observation?",
  },
  reject: {
    confirm: "Reject observation",
    text: "A rejected observation is never sent or shown publicly. Say what is wrong so the observer can correct it.",
    title: "Reject this observation?",
  },
  reopen: {
    confirm: "Reopen observation",
    text: "The observation goes back to awaiting acceptance. Say why it is being reopened.",
    title: "Reopen this observation?",
  },
  review: {
    confirm: "Save review",
    text: "A review is a second look. It is shown on the record and never holds back WIS2 or email.",
    title: "Review this observation",
  },
};

export function QcBadge({ state }: { state: QcState }) {
  return <Badge variant={STATE_VARIANT[state]}>{STATE_LABEL[state]}</Badge>;
}

export function decisionError(
  error: unknown,
  status: number | undefined
): string {
  if (error && typeof error === "object" && "detail" in error) {
    const { detail } = error as { detail: unknown };
    if (typeof detail === "string") return detail;
  }
  if (isSynopRefusal(error)) return error.detail.message;
  if (status === 403) {
    return "You need an eRegister permission, and cannot review your own observation.";
  }
  return "The decision could not be saved. Try again.";
}

function utcLabel(iso: string): string {
  const stamp = iso.endsWith("Z") ? iso : `${iso}Z`;
  return new Date(stamp).toISOString().slice(0, 16).replace("T", " ");
}

/** The four decision calls answer the same shapes; one type lets them share a caller. */
interface DecisionResult {
  data?: RegisterObservationRead;
  error?: unknown;
  response?: Response;
}

function decide(
  client: AccountClient,
  action: QcAction,
  id: string,
  reason: string,
  outcome: ReviewOutcome,
  seenUpdatedAt: string
): Promise<DecisionResult> {
  const path = { observation_id: id };
  const text = reason.trim() || null;
  if (action === "review") {
    return eregisterReviewRegisterObservation({
      body: { note: text, outcome, updated_at: seenUpdatedAt },
      client,
      path,
      throwOnError: false as const,
    });
  }
  const options = {
    body: { reason: text, updated_at: seenUpdatedAt },
    client,
    path,
    throwOnError: false as const,
  };
  if (action === "accept") return eregisterAcceptRegisterObservation(options);
  if (action === "reject") return eregisterRejectRegisterObservation(options);
  return eregisterReopenRegisterObservation(options);
}

/** What was typed in a decision that the register refused, for the next try. */
interface TypedDecision {
  outcome: ReviewOutcome;
  reason: string;
}

function DecisionDialog({
  action,
  hourRevision,
  onClose,
  onDecided,
  onRefused,
  observation,
  typed,
}: {
  action: QcAction;
  hourRevision?: (observedAt: string) => number;
  observation: RegisterObservationRead;
  onClose: () => void;
  onDecided: (updated: RegisterObservationRead, revision?: number) => void;
  onRefused: (message: string, typed: TypedDecision) => void;
  typed: TypedDecision | null;
}) {
  const client = useAccountClient();
  const [reason, setReason] = useState(typed?.reason ?? "");
  const [outcome, setOutcome] = useState<ReviewOutcome>(
    typed?.outcome ?? "reviewed"
  );
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const copy = DIALOG_COPY[action];
  const needsReason =
    REASON_REQUIRED[action] || (action === "review" && outcome === "query");
  const tooShort = needsReason && reason.trim().length < MIN_REASON;

  const submit = () => {
    const revision = hourRevision?.(observation.observed_at);
    setPending(true);
    setError(null);
    decide(
      client,
      action,
      observation.id,
      reason,
      outcome,
      observation.updated_at
    )
      .then((result) => {
        if (result.error || !result.data) {
          const status = result.response?.status;
          const text = decisionError(result.error, status);
          // The entry is no longer as shown: this dialog would send the same version
          // again and again.
          if (status === 409) onRefused(text, { outcome, reason });
          else setError(text);
          return;
        }
        onDecided(result.data, revision);
        onClose();
      })
      .catch(() => setError("The decision could not be saved. Try again."))
      .finally(() => setPending(false));
  };

  return (
    <Dialog onOpenChange={(open) => !open && onClose()} open>
      <DialogContent className="sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{copy.title}</DialogTitle>
          <DialogDescription>
            {copy.text} Observation {utcLabel(observation.observed_at)} UTC.
          </DialogDescription>
        </DialogHeader>
        {action === "review" ? (
          <fieldset className="flex gap-4 text-sm">
            <legend className="sr-only">Review outcome</legend>
            {(["reviewed", "query"] as const).map((value) => (
              <label className="flex items-center gap-1.5" key={value}>
                <input
                  checked={outcome === value}
                  name="review-outcome"
                  onChange={() => setOutcome(value)}
                  type="radio"
                />
                {value === "reviewed" ? "Reviewed" : "Query"}
              </label>
            ))}
          </fieldset>
        ) : null}
        <label className="grid gap-1.5 text-sm" htmlFor="qc-reason">
          <span className="font-medium">
            {needsReason ? "Reason (required)" : "Note (optional)"}
          </span>
          <Textarea
            id="qc-reason"
            maxLength={1000}
            onChange={(event) => setReason(event.target.value)}
            rows={3}
            value={reason}
          />
        </label>
        {error ? (
          <p className="text-destructive text-sm" role="alert">
            {error}
          </p>
        ) : null}
        <DialogFooter>
          <Button onClick={onClose} variant="outline">
            Cancel
          </Button>
          <Button disabled={pending || tooShort} onClick={submit}>
            {pending ? "Saving…" : copy.confirm}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}

/** The IWXXM METAR check in words; the weight only repeats what the text says. */
function IwxxmLine({ observation }: { observation: RegisterObservationRead }) {
  const status = iwxxmStatus(observation);
  if (!status) return null;
  return (
    <p
      className={
        status.ok
          ? "text-muted-foreground text-xs"
          : "text-foreground text-xs font-medium"
      }
    >
      {status.text} <RegisterReference field="iwxxm" />
    </p>
  );
}

function ObservationLine({
  observation,
}: {
  observation: RegisterObservationRead;
}) {
  const issues = observation.issues ?? [];
  const warnings = issues.filter((issue) => issue.severity === "warning");
  // An entry with an error cannot be accepted: say why before anybody tries.
  const errors = issues.filter((issue) => issue.severity !== "warning");
  return (
    <div className="min-w-0 flex-1 space-y-1">
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <span className="font-medium tabular-nums">
          {utcLabel(observation.observed_at)} UTC
        </span>
        <QcBadge state={observation.state} />
        <span className="text-muted-foreground text-xs">
          Recorded by {observation.actor_name ?? "an unknown user"}
        </span>
      </div>
      {observation.coded ? (
        <code className="bg-muted block rounded px-2 py-1 font-mono text-xs wrap-break-word whitespace-pre-wrap tabular-nums">
          <CodedReport text={observation.coded} />
        </code>
      ) : null}
      {errors.length > 0 ? (
        <ul className="text-destructive list-disc pl-5 text-xs">
          {errors.map((issue) => (
            <li key={`${issue.field}-${issue.code}-${issue.message}`}>
              Error: {issue.message}{" "}
              <RegisterReference code={issue.code} field={issue.field} />
            </li>
          ))}
        </ul>
      ) : null}
      {warnings.length > 0 ? (
        <ul className="text-foreground marker:text-warning list-disc pl-5 text-xs">
          {warnings.map((issue) => (
            <li key={`${issue.field}-${issue.code}`}>
              {issue.message}{" "}
              <RegisterReference code={issue.code} field={issue.field} />
            </li>
          ))}
        </ul>
      ) : null}
      <IwxxmLine observation={observation} />
      {observation.review_outcome ? (
        <p className="text-muted-foreground text-xs">
          {observation.review_outcome === "query" ? "Query" : "Reviewed"}
          {observation.review_note ? `: ${observation.review_note}` : ""}
        </p>
      ) : null}
      {observation.qc_notes ? (
        <p className="text-muted-foreground text-xs">{observation.qc_notes}</p>
      ) : null}
    </div>
  );
}

type QueueStatus = "loading" | "ready" | "error";

interface QueueQuery {
  reviewed?: boolean;
  state: string;
}

/** One server-side queue: the rows of the current page and the total. */
function useQueue(query: QueueQuery, refresh: number) {
  const [page, setPage] = useState(0);
  const [items, setItems] = useState<RegisterObservationRead[]>([]);
  const [total, setTotal] = useState(0);
  const [status, setStatus] = useState<QueueStatus>("loading");
  const { reviewed, state } = query;

  useEffect(() => {
    let active = true;
    // The refresh counter re-runs this effect after a decision.
    if (refresh < 0) return;
    setStatus("loading");
    eregisterListRegisterObservations({
      query: {
        kind: "SYNOP",
        limit: PAGE_SIZE,
        offset: page * PAGE_SIZE,
        reviewed,
        state,
        station_id: STATION,
      },
      throwOnError: false,
    })
      .then((result) => {
        if (!active) return;
        if (result.error || !result.data) {
          setStatus("error");
          return;
        }
        setItems(result.data.observations);
        setTotal(result.data.total ?? result.data.observations.length);
        setStatus("ready");
      })
      .catch(() => {
        if (active) setStatus("error");
      });
    return () => {
      active = false;
    };
  }, [page, refresh, reviewed, state]);

  const pages = Math.max(1, Math.ceil(total / PAGE_SIZE));
  // A page emptied by decisions steps back instead of showing nothing.
  useEffect(() => {
    if (status === "ready" && items.length === 0 && page > 0) {
      setPage(page - 1);
    }
  }, [status, items.length, page]);
  return { items, page, pages, setPage, status, total };
}

function Pager({
  page,
  pages,
  setPage,
}: {
  page: number;
  pages: number;
  setPage: (page: number) => void;
}) {
  if (pages <= 1) return null;
  return (
    <div className="flex items-center justify-between gap-2 border-t px-4 py-2 text-xs">
      <Button
        disabled={page === 0}
        onClick={() => setPage(page - 1)}
        size="sm"
        variant="outline"
      >
        Previous
      </Button>
      <span className="text-muted-foreground">
        {`Page ${page + 1} of ${pages}`}
      </span>
      <Button
        disabled={page >= pages - 1}
        onClick={() => setPage(page + 1)}
        size="sm"
        variant="outline"
      >
        Next
      </Button>
    </div>
  );
}

interface RowAction {
  action: QcAction;
  disabled?: boolean;
  label: string;
}

/** The key each row action needs (#3424). */
export const ACTION_KEYS: Record<QcAction, EregisterActionKey> = {
  accept: "eregister.observations.accept",
  reject: "eregister.observations.reject",
  reopen: "eregister.observations.reopen",
  review: "eregister.observations.review",
};

/** The actions the API's lifecycle table decides per row (`allowed_actions`, #1181). */
const SERVER_DECIDED: ReadonlySet<QcAction> = new Set<QcAction>([
  "accept",
  "reject",
  "reopen",
]);
/** Shown in the row when its state or kind rules out a button. */
export function blockedLine(labels: string[]): string {
  return `${labels.join(" and ")}: not available for this observation's state or kind.`;
}

/**
 * Whether the row's state and kind allow this action. The API computes
 * `allowed_actions` from those alone; a WIS2 file or email already queued or
 * sent can still refuse with a 409 whose detail the dialog shows, and
 * permissions and the four-eyes rule stay with the server. The API always
 * sends the field; a row without it (an older API) is not second-guessed.
 */
export function serverAllows(
  observation: RegisterObservationRead,
  action: QcAction
): boolean {
  if (!SERVER_DECIDED.has(action)) return true;
  const allowed = observation.allowed_actions;
  return allowed === undefined || allowed.includes(action);
}

function blockedLabels(
  entries: RowAction[],
  item: RegisterObservationRead
): string[] {
  return entries
    .filter((entry) => !serverAllows(item, entry.action))
    .map((entry) => entry.label);
}

/** A visible reason, since a disabled button cannot be focused for a tooltip. */
function BlockedNote({ labels }: { labels: string[] }) {
  if (labels.length === 0) return null;
  return (
    <span className="text-muted-foreground text-xs">{blockedLine(labels)}</span>
  );
}

function QueueSection({
  actions,
  empty,
  heading,
  onAct,
  onOverridden,
  query,
  refresh,
  userId,
}: {
  actions: (item: RegisterObservationRead, own: boolean) => RowAction[];
  empty: string;
  heading: string;
  onAct: (action: QcAction, observation: RegisterObservationRead) => void;
  onOverridden: (updated: RegisterObservationRead) => void;
  query: QueueQuery;
  refresh: number;
  userId: string;
}) {
  const { items, page, pages, setPage, status, total } = useQueue(
    query,
    refresh
  );
  return (
    <section aria-label={heading}>
      <p className="text-muted-foreground border-b px-4 py-2 text-xs font-medium tracking-wide uppercase">
        {heading} ({status === "ready" ? total : "…"})
      </p>
      {status === "error" ? (
        <p className="text-destructive px-4 py-3 text-sm" role="alert">
          This list could not be loaded.
        </p>
      ) : null}
      {status === "ready" && items.length === 0 ? (
        <p className="text-muted-foreground px-4 py-3 text-sm" role="status">
          {empty}
        </p>
      ) : null}
      <ul className="divide-y">
        {items.map((item) => {
          const own = item.actor_id === userId;
          return (
            <li
              className="flex flex-wrap items-start gap-3 px-4 py-2"
              key={item.id}
            >
              <ObservationLine observation={item} />
              <BufrCheck
                observation={item}
                onOverridden={onOverridden}
                userId={userId}
              />
              <div className="flex flex-col items-end gap-1">
                {own && query.reviewed === false ? (
                  <span className="text-muted-foreground text-xs">
                    Your observation: another person reviews it
                  </span>
                ) : null}
                <div className="flex gap-2">
                  {actions(item, own).map((entry) => (
                    <Button
                      disabled={
                        entry.disabled || !serverAllows(item, entry.action)
                      }
                      key={entry.action}
                      onClick={() => onAct(entry.action, item)}
                      size="sm"
                      variant={
                        entry.action === "accept" ? "default" : "outline"
                      }
                    >
                      {entry.label}
                    </Button>
                  ))}
                </div>
                <BlockedNote labels={blockedLabels(actions(item, own), item)} />
              </div>
            </li>
          );
        })}
      </ul>
      <Pager page={page} pages={pages} setPage={setPage} />
    </section>
  );
}

/**
 * Register queues, read from the server by state (not from the page's last
 * rows): observations awaiting acceptance, and accepted observations nobody
 * has reviewed yet. The observer accepts alone; a review by someone else is
 * optional and never holds anything back. The server is authoritative; the
 * buttons only mirror what it will accept.
 */
export function QcQueue({
  hourRevision,
  onDecided,
  userId,
}: {
  hourRevision?: (observedAt: string) => number;
  onDecided: (updated: RegisterObservationRead, revision?: number) => void;
  userId: string;
}) {
  const [active, setActive] = useState<{
    action: QcAction;
    observation: RegisterObservationRead;
  } | null>(null);
  const [refresh, setRefresh] = useState(0);
  const [refusal, setRefusal] = useState<string | null>(null);
  const [typed, setTyped] = useState<(TypedDecision & { of: string }) | null>(
    null
  );
  const decided = useCallback(
    (updated: RegisterObservationRead, revision?: number) => {
      setTyped(null);
      setRefresh((value) => value + 1);
      if (revision === undefined) onDecided(updated);
      else onDecided(updated, revision);
    },
    [onDecided]
  );
  const onAct = (action: QcAction, observation: RegisterObservationRead) => {
    setRefusal(null);
    setActive({ action, observation });
  };
  // The same decision about the same entry: a reason to reject is no note to accept, and
  // none for another entry of the hour.
  const decisionOf = (action: QcAction, observation: RegisterObservationRead) =>
    `${action} ${observation.id}`;
  const refused = (
    action: QcAction,
    observation: RegisterObservationRead,
    message: string,
    kept: TypedDecision
  ) => {
    setActive(null);
    setTyped({ ...kept, of: decisionOf(action, observation) });
    setRefusal(
      `${utcLabel(observation.observed_at)} UTC, nothing was changed: ${message}. The lists below are read again.`
    );
    setRefresh((value) => value + 1);
  };
  const can = useEregisterCan();
  // One key per action (#3424): a button the server would refuse is not shown.
  const held = (entries: RowAction[]) =>
    entries.filter((entry) => can(ACTION_KEYS[entry.action]));

  return (
    <SectionCard title="Acceptance and review">
      {refusal ? (
        <p className="text-destructive border-b px-4 py-3 text-sm" role="alert">
          {refusal}
        </p>
      ) : null}
      <QueueSection
        actions={() =>
          held([
            { action: "accept", label: "Accept" },
            { action: "reject", label: "Reject" },
          ])
        }
        empty="No observations are waiting for acceptance."
        heading="Awaiting acceptance"
        onAct={onAct}
        onOverridden={decided}
        query={{ state: "draft,qc_pending" }}
        refresh={refresh}
        userId={userId}
      />
      <QueueSection
        actions={(_item, own) =>
          held([
            { action: "review", disabled: own, label: "Review" },
            { action: "reopen", label: "Reopen" },
          ])
        }
        empty="No accepted observations are waiting for a review."
        heading="Review queue"
        onAct={onAct}
        onOverridden={decided}
        query={{ reviewed: false, state: "accepted" }}
        refresh={refresh}
        userId={userId}
      />
      {active ? (
        <DecisionDialog
          action={active.action}
          hourRevision={hourRevision}
          observation={active.observation}
          onClose={() => setActive(null)}
          onDecided={decided}
          onRefused={(message, kept) =>
            refused(active.action, active.observation, message, kept)
          }
          typed={
            typed?.of === decisionOf(active.action, active.observation)
              ? typed
              : null
          }
        />
      ) : null}
    </SectionCard>
  );
}
