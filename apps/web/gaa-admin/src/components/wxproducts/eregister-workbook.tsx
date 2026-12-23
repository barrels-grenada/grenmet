"use client";

import type {
  RegisterObservationRead,
  SynopValidationIssue,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Checkbox } from "@barrelsgd/ui/components/ui/checkbox";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { NOT_SENT } from "@barrelsgd/ui/lib/not-sent";
import { cn } from "@barrelsgd/ui/lib/utils";
import {
  CircleAlert,
  CircleCheck,
  Mail,
  Save,
  Send,
  TriangleAlert,
} from "lucide-react";
import type { FormEvent, ReactNode } from "react";
import { useEffect, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";

const COPY_FEEDBACK_MS = 2000;

interface Station {
  icao: string;
  name: string;
  number: string;
  observer: string;
  position: string;
}

type ValidationIssue = SynopValidationIssue;
type Status = "idle" | "checking" | "valid" | "invalid" | "error";
/** "unchanged": the hour is already approved with these values; nothing was saved. */
export type SaveStatus =
  | "idle"
  | "saving"
  | "saved"
  | "unchanged"
  | "rejected"
  /** The check before saving gave no answer. */
  | "unchecked"
  /** Pressed without signal: nothing left this page. */
  | "offline"
  | "error";

/** Save and approve in one step; notes (warnings) ask for a confirmation first. */
export interface ApprovalController {
  /** An approval run is going on: the form is locked until it ends. */
  busy: boolean;
  /** Back to editing without approving. */
  cancel: () => void;
  /** Go ahead with the notes the observer has seen. */
  confirm: () => void;
  message: string | null;
  /** Check, save and (after confirming any notes) approve. */
  start: () => void;
  status: "idle" | "confirming" | "working" | "approved" | "error";
  /** How many notes the confirmation is about. */
  warningCount: number;
}

import type { StationSettings } from "./eregister-derived";
import { withDerived } from "./eregister-derived";
import type { FieldColumn } from "./eregister-layout";
import {
  cellUpdates,
  cellValue,
  columnKeys,
  FIELD_LABELS,
  REGISTER_SECTIONS,
  signDigit,
} from "./eregister-layout";
import type { SendController, SendTarget } from "./eregister-send";
import { describeSends } from "./eregister-send";
import type { SettingsSaveResult } from "./eregister-station-settings";
import { StationSettingsCard } from "./eregister-station-settings";
import { inBothTimes } from "./eregister-time";
import {
  PendingSettingsNote,
  RegisterTable,
  SectionCard,
  TimeMarks,
} from "./eregister-ui";

interface Props {
  approval?: ApprovalController;
  /** Holds `eregister.observations.email` (#3424); the button is hidden otherwise. */
  canEmail?: boolean;
  /** Holds `eregister.observations.publish` (#3424); the button is hidden otherwise. */
  canPublish?: boolean;
  /** The hour the readings were taken for, when the form now shows another one. */
  earlierHour?: string | null;
  expectedMetar?: string | null;
  issues: ValidationIssue[];
  metarPreview: string;
  observedAt: string;
  onBack: () => void;
  onSaveStationSettings?: (
    settings: StationSettings
  ) => Promise<SettingsSaveResult>;
  /** Clears the readings and keeps the hour; absent while something still runs. */
  onStartEmpty?: () => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onValidate: () => void;
  onValidationIssuesChange: (
    updater: (issues: ValidationIssue[]) => ValidationIssue[]
  ) => void;
  onValidationStateChange: (state: Status) => void;
  onValueChange: (key: string, value: string) => void;
  replacement?: {
    cancel: () => void;
    /** Absent for an account without `eregister.observations.correct`. */
    confirm?: () => void;
    holder: RegisterObservationRead;
    /** The signed-in observer recorded the entry that holds the hour. */
    own: boolean;
  };
  saveStatus: SaveStatus;
  send: SendController;
  /** Why nothing can be sent now (the values are not approved); null when it can. */
  sendBlocked?: string | null;
  station: Station;
  stationSettings?: StationSettings | null;
  validationStatus: Status;
  values: Record<string, string>;
}

// Groups 3 and 4 follow from the barometer as read; while the observer has not
// keyed them the worked-out group shows greyed in the cell (keying overrides).
const RULE_FILLED = new Set(["station_pressure", "msl_pressure"]);

function placeholderFor(
  column: FieldColumn,
  isUpper: boolean,
  shown: Record<string, string>
): string | undefined {
  if (isUpper) return undefined;
  if (column.signed?.role === "sign") return column.signed.example ?? "0";
  if (RULE_FILLED.has(column.key)) return shown[column.key] || undefined;
  return undefined;
}

function describedBy(severity: "error" | "warning" | undefined) {
  if (severity === "error") return "eregister-errors";
  return severity === "warning" ? "eregister-warnings" : undefined;
}

function issueSeverity(
  issues: ValidationIssue[],
  field: string
): "error" | "warning" | undefined {
  const matches = issues.filter((issue) => issue.field === field);
  if (matches.some((issue) => (issue.severity ?? "error") === "error")) {
    return "error";
  }
  return matches.length > 0 ? "warning" : undefined;
}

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
          id="eregister-send-statement"
          onCheckedChange={(checked) => send.setStated(checked === true)}
        />
        <Label htmlFor="eregister-send-statement">{STATEMENT}</Label>
      </div>
    </div>
  );
}

function SendStatus({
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

function replacementText({
  confirm,
  holder,
  own,
}: NonNullable<Props["replacement"]>) {
  const hour = new Date(holder.observed_at)
    .toISOString()
    .slice(0, 16)
    .replace("T", " ");
  const observer = own ? "you" : (holder.actor_name ?? "another observer");
  let state = "a draft";
  if (holder.state === "qc_pending") state = "waiting for a check";
  if (holder.state === "accepted") state = "approved";
  const found = `The entry for ${hour} UTC by ${observer} is ${state}.`;
  if (!confirm) {
    return `${found} Your values are not saved: your account cannot correct an entry. Someone with the eRegister observer role can.`;
  }
  return `${found} Your values replace it as a correction. The earlier entry stays listed, struck out. The hour counts again once your correction is approved.`;
}

function SaveConfirm({
  action,
  busy,
  cancel,
  children,
  confirm,
  label,
}: {
  action: string;
  busy: boolean;
  cancel: () => void;
  children: ReactNode;
  /** Absent: nothing to confirm, only the way back. */
  confirm?: () => void;
  label: string;
}) {
  const goBack = useRef<HTMLButtonElement>(null);
  // Focus the safe choice once, and always call the latest cancel.
  const latestCancel = useRef(cancel);
  latestCancel.current = cancel;
  useEffect(() => {
    goBack.current?.focus();
    const onKey = (event: KeyboardEvent) => {
      if (event.key === "Escape") latestCancel.current();
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, []);
  return (
    <div
      aria-describedby="eregister-confirm-text"
      aria-label={label}
      className="border-border border-l-warning bg-card space-y-2 rounded-md border border-l-4 px-3 py-2 text-sm"
      role="alertdialog"
    >
      <p id="eregister-confirm-text">{children}</p>
      <div className="flex flex-wrap gap-2">
        {confirm ? (
          <Button disabled={busy} onClick={confirm} type="button">
            {action}
          </Button>
        ) : null}
        <Button onClick={cancel} ref={goBack} type="button" variant="outline">
          Go back
        </Button>
      </div>
    </div>
  );
}

export function ERegisterWorkbook({
  station,
  values,
  observedAt,
  approval,
  replacement,
  canEmail = true,
  canPublish = true,
  earlierHour = null,
  issues,
  validationStatus,
  saveStatus,
  send,
  sendBlocked = null,
  metarPreview,
  expectedMetar,
  onBack,
  onValueChange,
  onValidationIssuesChange,
  onValidationStateChange,
  onValidate,
  onStartEmpty,
  onSubmit,
  onSaveStationSettings,
  stationSettings = null,
}: Props) {
  const saving = saveStatus === "saving";
  const awaitingReplacement = replacement !== undefined;
  const errors = issues.filter(
    (issue) => (issue.severity ?? "error") === "error"
  );
  const warnings = issues.filter((issue) => issue.severity === "warning");
  const [copyState, setCopyState] = useState<"idle" | "copied" | "failed">(
    "idle"
  );
  // The grey cells show what the register calculates from the entries.
  const shown = withDerived(values, stationSettings);
  // Stable keys: the message plus how many identical messages come before it.
  const metarIssues = issues
    .filter((issue) => issue.field === "metar_text")
    .map((issue, position, all) => ({
      key: `${issue.message}-${all.slice(0, position).filter((earlier) => earlier.message === issue.message).length}`,
      message: issue.message,
    }));
  const copyLabel = { idle: "Copy", copied: "Copied", failed: "Copy failed" }[
    copyState
  ];
  const copyStatus = copyState === "idle" ? "" : copyLabel;
  async function copyMetar() {
    try {
      await navigator.clipboard.writeText(expectedMetar ?? metarPreview);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    setTimeout(() => setCopyState("idle"), COPY_FEEDBACK_MS);
  }
  const changed = (keys: readonly string[]) => {
    onValidationIssuesChange((current) =>
      current.filter((issue) => !keys.includes(issue.field))
    );
    onValidationStateChange("idle");
  };
  const renderTable = (section: (typeof REGISTER_SECTIONS)[number]) => (
    <RegisterTable
      context={{ station: stationSettings }}
      key={section.title}
      renderValue={(column: FieldColumn, layer) => {
        const upper = layer === "upper" ? column.upper : undefined;
        const keys = upper ? [upper.key] : columnKeys(column);
        const severity = keys
          .map((k) => issueSeverity(issues, k))
          .reduce<"error" | "warning" | undefined>(
            (worst, next) =>
              worst === "error" || next === "error" ? "error" : (worst ?? next),
            undefined
          );
        if (column.computed && layer === "lower") {
          // Calculated from other entries (visibility code, dew point, humidity).
          return (
            <Input
              aria-label={`${column.label} (${column.code}), calculated`}
              className={cn(
                "bg-muted text-body-sm text-muted-foreground h-9 cursor-default rounded-none border-0 px-0.5 text-center font-mono shadow-none",
                column.signed?.role === "sign" ? "w-10" : "w-12"
              )}
              readOnly
              tabIndex={-1}
              value={cellValue(column, shown)}
            />
          );
        }
        let maxLength: number | undefined;
        if (upper) maxLength = upper.maxLength ?? 4;
        else if (column.parts) maxLength = column.parts.length;
        else if (column.signed) {
          maxLength = column.signed.role === "sign" ? 2 : 3;
        }
        const sign = !upper && column.signed?.role === "sign";
        let width = "w-12";
        if (column.wide) width = "w-56 text-left";
        else if (column.size === "md") width = "w-16";
        else if (sign) width = "w-8";
        let value = cellValue(column, values);
        if (upper) value = values[upper.key] ?? "";
        else if (sign) value = signDigit(column, values);
        const entry = (
          <Input
            aria-describedby={describedBy(severity)}
            aria-invalid={severity === "error" || undefined}
            aria-label={
              upper
                ? `${upper.label} (${upper.code})`
                : `${column.label} (${column.code})`
            }
            className={cn(
              "bg-muted/40 text-body-sm hover:bg-muted/70 h-9 rounded-none border-0 border-b-2 border-transparent px-0.5 text-center font-mono shadow-none focus-visible:ring-2 focus-visible:ring-inset",
              width,
              severity === "error" &&
                "border-destructive bg-destructive/10 text-destructive",
              severity === "warning" && "border-warning bg-warning-soft/30"
            )}
            maxLength={maxLength}
            onChange={(event) => {
              const text = event.target.value;
              if (upper) {
                onValueChange(upper.key, text);
              } else {
                for (const [key, keyed] of cellUpdates(column, text, values)) {
                  onValueChange(key, keyed);
                }
              }
              onValidationIssuesChange((current) =>
                current.filter((issue) => !keys.includes(issue.field))
              );
              onValidationStateChange("idle");
            }}
            placeholder={placeholderFor(column, upper !== undefined, shown)}
            value={value}
          />
        );
        if (!sign) return entry;
        // The indicator digit is printed, like the grey indicators beside it.
        return (
          <div className="flex items-center">
            <span
              aria-hidden="true"
              className="text-body-sm text-muted-foreground w-3 text-right font-mono"
            >
              {column.signed?.prefix}
            </span>
            {entry}
          </div>
        );
      }}
      section={section}
      values={shown}
    />
  );
  return (
    <div className="flex flex-col gap-6">
      <div className="flex flex-col items-start gap-3">
        <PageHeader title="Weather Electronic Register" />
        <div className="flex flex-wrap items-center gap-2">
          <Button onClick={() => onBack()} variant="outline">
            Observation archive
          </Button>
          <Button aria-current="page">New observation</Button>
        </div>
      </div>

      <form className="flex flex-col gap-6" onSubmit={onSubmit}>
        <fieldset
          className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0"
          disabled={approval?.busy || saving}
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-wrap items-stretch gap-4">
              {REGISTER_SECTIONS.slice(0, 1).map(renderTable)}
              <SectionCard
                action={<Badge variant="light-info">Draft · QC required</Badge>}
                className="w-fit max-w-full"
                title="Observation"
              >
                <dl className="space-y-3 p-4 text-sm">
                  <div>
                    <dt className="font-medium">{station.name}</dt>
                    <dd className="text-muted-foreground">
                      Station {station.number} ({station.icao}) ·{" "}
                      {station.position}
                    </dd>
                  </div>
                  <div>
                    <dt className="text-muted-foreground">Observation hour</dt>
                    <dd className="font-medium tabular-nums">
                      {observedAt.replace("T", " ")} UTC
                    </dd>
                  </div>
                </dl>
              </SectionCard>
            </div>
            {earlierHour ? (
              <div
                className="border-border border-l-warning bg-card text-foreground flex flex-wrap items-center gap-3 rounded-md border border-l-4 px-3 py-2 text-xs"
                role="status"
              >
                <p>
                  These readings are from {earlierHour.replace("T", " ")} UTC.
                  For a new observation, start with an empty form.
                </p>
                <Button
                  disabled={!onStartEmpty}
                  onClick={onStartEmpty}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Start {observedAt.slice(11)} UTC empty
                </Button>
              </div>
            ) : null}
            {REGISTER_SECTIONS.slice(1).map(renderTable)}
            <div className="flex flex-wrap items-start gap-4">
              <TimeMarks
                renderInput={(key, label) => (
                  <Input
                    aria-label={`Time mark: ${label}`}
                    className="h-9 w-28 text-center font-mono"
                    maxLength={16}
                    onChange={(event) => {
                      onValueChange(key, event.target.value);
                      changed([key]);
                    }}
                    value={values[key] ?? ""}
                  />
                )}
                values={values}
              />
              {onSaveStationSettings ? null : (
                <PendingSettingsNote settings={stationSettings} />
              )}
            </div>
          </div>
          {errors.length > 0 && (
            <div
              className="border-destructive/30 border-l-destructive bg-destructive/5 text-destructive space-y-1 rounded-md border border-l-4 px-3 py-2 text-xs"
              id="eregister-errors"
              role="alert"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <CircleAlert className="size-3.5" />
                Error · fix before saving
              </p>
              {errors.map((issue) => (
                <p key={`${issue.field}-${issue.message}`}>
                  <strong>{FIELD_LABELS[issue.field] ?? issue.field}</strong>:{" "}
                  {issue.message}
                </p>
              ))}
            </div>
          )}
          {warnings.length > 0 && (
            <div
              className="border-border border-l-warning bg-card text-foreground space-y-1 rounded-md border border-l-4 px-3 py-2 text-xs"
              id="eregister-warnings"
              role="status"
            >
              <p className="flex items-center gap-1.5 font-semibold">
                <TriangleAlert className="text-warning size-3.5" />
                Note · does not block saving
              </p>
              {warnings.map((issue) => (
                <p key={`${issue.field}-${issue.message}`}>
                  <strong>{FIELD_LABELS[issue.field] ?? issue.field}</strong>:{" "}
                  {issue.message}
                </p>
              ))}
            </div>
          )}
          <div className="flex flex-wrap items-center justify-between gap-3">
            <p className="text-muted-foreground text-xs">
              {validationStatus === "valid"
                ? "WMO checks passed for the current workbook."
                : "Validate to check the entries against the WMO code tables. Errors block saving; notes only advise."}
            </p>
            <div className="flex flex-wrap gap-2">
              <Button
                disabled={validationStatus === "checking"}
                onClick={onValidate}
                type="button"
                variant="outline"
              >
                {validationStatus === "checking"
                  ? "Checking…"
                  : "Validate observation"}
              </Button>
              {canPublish ? (
                <Button
                  aria-describedby={
                    sendBlocked ? "eregister-send-reason" : undefined
                  }
                  disabled={send.pending !== null || sendBlocked !== null}
                  onClick={() => send.request("wis2")}
                  type="button"
                  variant="ghost"
                >
                  <Send />
                  Send last obs
                </Button>
              ) : null}
              {canEmail ? (
                <Button
                  aria-describedby={
                    sendBlocked ? "eregister-send-reason" : undefined
                  }
                  disabled={send.pending !== null || sendBlocked !== null}
                  onClick={() => send.request("email")}
                  type="button"
                  variant="ghost"
                >
                  <Mail />
                  Email observation
                </Button>
              ) : null}
              <Button
                disabled={saving || approval?.busy || awaitingReplacement}
                type="submit"
                variant={approval ? "outline" : "default"}
              >
                <Save />
                {saving ? "Saving…" : "Save draft"}
              </Button>
              {approval ? (
                <Button
                  disabled={
                    saving ||
                    awaitingReplacement ||
                    validationStatus === "checking" ||
                    send.pending !== null ||
                    approval.busy ||
                    approval.status === "confirming"
                  }
                  onClick={approval.start}
                  type="button"
                >
                  <CircleCheck />
                  {approval.busy ? "Approving…" : "Save and approve"}
                </Button>
              ) : null}
            </div>
          </div>
          {replacement && !approval?.busy && (
            <SaveConfirm
              action="Replace it with my values"
              busy={saving}
              cancel={replacement.cancel}
              confirm={replacement.confirm}
              key={replacement.holder.id}
              label="Confirm replacement"
            >
              {replacementText(replacement)}
            </SaveConfirm>
          )}
          {approval?.status === "confirming" && (
            <SaveConfirm
              action="Approve anyway"
              busy={saving}
              cancel={approval.cancel}
              confirm={approval.confirm}
              label="Confirm approval"
            >
              This observation has {approval.warningCount}{" "}
              {approval.warningCount === 1 ? "note" : "notes"} (listed above).
              Approving saves it and queues it for WIS2 and email.
            </SaveConfirm>
          )}
          {approval?.status === "approved" && (
            <p className="text-xs" role="status">
              {approval.message ?? "Approved."}
            </p>
          )}
          {approval?.status === "error" && (
            <p className="text-destructive text-xs" role="alert">
              {approval.message ?? "The observation could not be approved."}
            </p>
          )}
          {(canEmail || canPublish) && sendBlocked ? (
            <p
              className="text-muted-foreground text-xs"
              id="eregister-send-reason"
            >
              {sendBlocked}
            </p>
          ) : null}
          <SendStatus
            observedAt={observedAt}
            send={send}
            station={station.number}
          />
          {saveStatus === "saved" && approval?.status !== "approved" && (
            <p className="text-muted-foreground text-xs" role="status">
              Draft saved. Approve it to send it to WIS2 and email.
            </p>
          )}
          {saveStatus === "unchanged" && approval?.status !== "approved" && (
            <p className="text-muted-foreground text-xs" role="status">
              This hour is already approved with these values. Nothing was
              changed.
            </p>
          )}
          {saveStatus === "rejected" && (
            <p className="text-destructive text-xs" role="alert">
              The entry for this hour was rejected in the meantime, so nothing
              was saved. Ask why first. If your values are right, save again:
              that makes a new entry.
            </p>
          )}
          {saveStatus === "unchecked" && (
            <p className="text-destructive text-xs" role="alert">
              Not saved: the checks could not run. What you typed is still here.
              Try again.
            </p>
          )}
          {/* A check that was only asked for; an approval says it in its own words. */}
          {validationStatus === "error" &&
            saveStatus === "idle" &&
            approval?.status !== "error" && (
              <p className="text-destructive text-xs" role="alert">
                The checks could not run. Try again.
              </p>
            )}
          {saveStatus === "offline" && (
            <p className="text-destructive text-xs" role="alert">
              {NOT_SENT}
            </p>
          )}
          {saveStatus === "error" && (
            <p className="text-destructive text-xs" role="alert">
              Draft could not be saved. Check the API and try again.
            </p>
          )}
        </fieldset>
      </form>
      {/* A form of its own: inside the one above, saving it also saved a draft. */}
      {onSaveStationSettings ? (
        <fieldset
          className="m-0 min-w-0 border-0 p-0"
          disabled={approval?.busy}
        >
          <StationSettingsCard
            key={JSON.stringify(stationSettings)}
            onSave={onSaveStationSettings}
            settings={stationSettings}
          />
        </fieldset>
      ) : null}
      <div className="grid gap-6 xl:grid-cols-2">
        <SectionCard
          action={<Badge variant="secondary">Preview</Badge>}
          title="SYNOP"
        >
          <div className="space-y-3 p-4">
            <p className="text-muted-foreground text-xs">
              WMO encoder will generate this after code-table and cross-field
              validation.
            </p>
            <code className="bg-muted text-muted-foreground block rounded-lg px-3 py-3 font-mono text-xs">
              Pending validation · {station.number} ·{" "}
              {observedAt.replace("T", " ")} UTC
            </code>
          </div>
        </SectionCard>
        <SectionCard
          action={
            <Badge variant="secondary">
              {expectedMetar ? "Checked" : "Preview"}
            </Badge>
          }
          title="METAR / SPECI"
        >
          <div className="space-y-3 p-4">
            <p className="text-muted-foreground text-xs">
              Built from the observation (SPECI is a special report: the same
              elements are checked). Copy it, or type the report you send; each
              element that differs from the observation is flagged.
            </p>
            <code className="bg-muted block overflow-x-auto rounded-lg px-3 py-3 font-mono text-xs whitespace-nowrap">
              {expectedMetar ?? metarPreview}
            </code>
            <div className="flex gap-2">
              <Input
                aria-label="METAR or SPECI as sent"
                className="font-mono text-xs"
                disabled={approval?.busy || saving}
                maxLength={400}
                onChange={(event) =>
                  onValueChange("metar_text", event.target.value)
                }
                placeholder="METAR TGPY 071200Z 07015KT 9999 FEW018 28/21 Q1016="
                value={values.metar_text ?? ""}
              />
              <Button onClick={copyMetar} type="button" variant="outline">
                {copyLabel}
              </Button>
              <span
                aria-live="polite"
                className="sr-only"
                data-testid="copy-status"
              >
                {copyStatus}
              </span>
            </div>
            {metarIssues.map(({ key, message }) => (
              <p
                className="text-xs text-amber-700 dark:text-amber-400"
                key={key}
              >
                {message}
              </p>
            ))}
          </div>
        </SectionCard>
      </div>
    </div>
  );
}
