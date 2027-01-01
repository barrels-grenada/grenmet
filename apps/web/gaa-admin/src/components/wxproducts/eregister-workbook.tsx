"use client";

import type {
  RegisterObservationRead,
  SynopValidationIssue,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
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
import Link from "next/link";
import type {
  ChangeEvent,
  ClipboardEvent,
  DragEvent,
  FormEvent,
  ReactNode,
  RefObject,
} from "react";
import { useEffect, useId, useRef, useState } from "react";
import { PageHeader } from "@/components/layout/page-header";
import { RegisterReference } from "./eregister-reference";

// FM 12 §12.2.6.6.1 and the hourly window in synop_weather.past_weather_hours.
const UTC_HOUR = /^(?:[01]\d|2[0-3])$/u;
const MAIN_INTERVAL = 6;
const INTERMEDIATE_INTERVAL = 3;

function pastWeatherHint(hour: string) {
  if (!UTC_HOUR.test(hour)) return null;
  if (Number(hour) % MAIN_INTERVAL === 0)
    return "Main SYNOP · W1W2 over the past 6 hours";
  if (Number(hour) % INTERMEDIATE_INTERVAL === 0)
    return "Intermediate SYNOP · W1W2 over the past 3 hours";
  return "Hourly SYNOP · W1W2 over the past hour";
}

const COPY_FEEDBACK_MS = 2000;
const REPORTED_VERTICAL_VISIBILITY = /(?:^|\s)VV\d{3}(?=\s|=|$)/u;
/** What was put into a box and not used: the box holds what it held before. */
export const NOT_TAKEN = "not_taken";
const PRECIP_INDICATOR_DIGIT = /^[0-4]$/u;
const INNER_SPACE = /\s/u;
const LEADING_SPACE = /^\s/u;
const LINE_END = /[\r\n]+$/u;
const KEYBOARD_INSERTIONS = new Set([
  "insertText",
  "insertReplacementText",
  "insertFromPaste",
  "insertCompositionText",
]);

interface Station {
  icao: string;
  name: string;
  number: string;
  observer: string;
  position: string;
}

/** `cell`: the one box of a refused entry; a sign and its digits share a field. */
export type ValidationIssue = SynopValidationIssue & { cell?: string };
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
  /** The register keeps the hour as an archive record. */
  | "archived"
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
  /** The values on the screen are the ones the register holds approved. */
  valuesApproved: boolean;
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
  entryEdit,
  FIELD_LABELS,
  fitsEntry,
  isMinusSign,
  REGISTER_SECTIONS,
  signDigit,
} from "./eregister-layout";
import { hasVerticalVisibilityHeight } from "./eregister-metar";
import type { SendController, SendTarget } from "./eregister-send";
import { describeSends } from "./eregister-send";
import type { SettingsSaveResult } from "./eregister-station-settings";
import { StationSettingsCard } from "./eregister-station-settings";
import type { TypedCopy } from "./eregister-typed";
import { KEPT_HOURS } from "./eregister-typed";
import {
  CodedReport,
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
  /** The entry replaced one that may or may not have been approved. */
  correctionInDoubt?: boolean;
  /** The hour the readings were taken for, when the form now shows another one. */
  earlierHour?: string | null;
  /** Why emailing is not possible now (the observation is not accepted); null when it is. */
  emailBlocked?: string | null;
  /** Null when the check finished without a report. */
  expectedMetar?: string | null;
  issues: ValidationIssue[];
  metarPreview: string;
  observedAt: string;
  /**
   * The form is for an hour of the paper archive: no approval here, no sending and no
   * report to copy. The page around it has the heading, the date and what came of a save.
   */
  oldHour?: boolean;
  onBack: () => void;
  /** Close every question that is open: what it was about has changed. */
  onCloseQuestions: () => void;
  /** Keep the sign box of this column open: its minus was changed here. */
  onOpenSign: (column: string) => void;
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
  /** The columns whose sign box stays open, for as long as this form lives. */
  openSigns?: readonly string[];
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
  station: Station;
  stationSettings?: StationSettings | null;
  /** Whether what is typed and not saved is kept on this computer. */
  typedCopy?: TypedCopy;
  /** Somebody else may have typed some of it. */
  typedUnsure?: boolean;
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
  field: string,
  cell: string
): "error" | "warning" | undefined {
  const matches = issues.filter((issue) =>
    issue.cell ? issue.cell === cell : issue.field === field
  );
  if (matches.some((issue) => (issue.severity ?? "error") === "error")) {
    return "error";
  }
  return matches.length > 0 ? "warning" : undefined;
}

const CONFIRM_TEXT: Record<SendTarget, string> = {
  email: "Email this observation to the configured distribution list?",
  wis2: "Queue this observation for WIS2 publication through wis2box?",
};

function SendStatus({ send }: { send: SendController }) {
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
          <Button
            disabled={send.pending !== null}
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
  emailBlocked = null,
  correctionInDoubt = false,
  issues,
  validationStatus,
  saveStatus,
  send,
  metarPreview,
  expectedMetar,
  oldHour = false,
  onBack,
  onCloseQuestions,
  onOpenSign,
  openSigns = [],
  onValueChange,
  onValidationIssuesChange,
  onValidationStateChange,
  onValidate,
  onStartEmpty,
  onSubmit,
  onSaveStationSettings,
  stationSettings = null,
  typedCopy = null,
  typedUnsure = false,
}: Props) {
  const weatherIndicatorInput = useRef<HTMLInputElement>(null);
  const precipIndicatorHint = useId();
  const formId = useId();
  const hourHint = pastWeatherHint(values.time_utc ?? observedAt.slice(11, 13));
  const saving = saveStatus === "saving";
  const saveLabel = oldHour ? "Send for approval" : "Save draft";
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
  const copyNeedsCheck =
    hasVerticalVisibilityHeight(values) &&
    !REPORTED_VERTICAL_VISIBILITY.test(expectedMetar ?? "");
  const needsTypedMetar =
    expectedMetar === null &&
    (validationStatus === "valid" || validationStatus === "invalid");
  const verticalVisibilityCopyHint = needsTypedMetar
    ? "Type the report by hand."
    : "Check the observation to get a report with vertical visibility before copying.";
  async function copyMetar() {
    if (copyNeedsCheck) return;
    try {
      await navigator.clipboard.writeText(expectedMetar ?? metarPreview);
      setCopyState("copied");
    } catch {
      setCopyState("failed");
    }
    setTimeout(() => setCopyState("idle"), COPY_FEEDBACK_MS);
  }
  // What the register said of a value goes when the value changes: it is checked again.
  // What a box did not take goes only when somebody changes that box.
  const changed = (cell: string, keys: readonly string[]) => {
    onValidationIssuesChange((current) =>
      current.filter((issue) =>
        issue.cell ? issue.cell !== cell : !keys.includes(issue.field)
      )
    );
    onValidationStateChange("idle");
  };
  const notUsed = (cell: string, field: string, message: string) => {
    onValidationIssuesChange((current) => [
      ...current.filter((issue) => issue.cell !== cell),
      { cell, code: NOT_TAKEN, field, message, severity: "warning" },
    ]);
    // A question that is open was asked before this: its yes would be about less.
    onCloseQuestions();
  };
  const entryEvents = (
    value: string,
    {
      cell,
      field,
      name = "box",
    }: { cell: string; field: string; name?: string },
    change: (text: string, edit: ReturnType<typeof entryEdit>) => void,
    {
      takes = () => true,
      grouped = false,
      inputRef,
    }: {
      takes?: (text: string, beside: boolean) => boolean;
      grouped?: boolean;
      inputRef?: RefObject<HTMLInputElement | null>;
    } = {}
  ) => {
    const pasteMessage = `The pasted text does not fit in this ${name}, so it was not used. Type the value.`;
    const spaceMessage = `A space does not fit in this ${name}, so it was not used. Type the value without spaces.`;
    const besideSelection = (box: HTMLInputElement) =>
      (box.selectionEnd ?? 0) - (box.selectionStart ?? 0) < box.value.length;
    const fits = (box: HTMLInputElement, text: string, dropped = false) =>
      takes(text, dropped ? Boolean(value) : besideSelection(box)) &&
      fitsEntry(box, text, dropped);
    const refuseCut = (
      event: ClipboardEvent<HTMLInputElement> | DragEvent<HTMLInputElement>,
      text: string,
      dropped = false
    ) => {
      if (fits(event.currentTarget, text, dropped)) return;
      event.preventDefault();
      notUsed(cell, field, pasteMessage);
    };
    // React synthesizes onBeforeInput from other events, without the native inputType.
    // A prevented paste never reaches beforeinput. For compositions the browser can
    // require the edit to go through, so let onChange reject it once.
    let refused: { inputType: string; message: string } | undefined;
    // What a composing keyboard offered. The browser cuts it to maxLength first.
    let offered: { inputType: string; text: string } | undefined;
    return {
      onChange: (event: ChangeEvent<HTMLInputElement>) => {
        const box = event.currentTarget;
        const text = box.value;
        const edit = entryEdit(value, text, box.selectionStart);
        const { added } = edit;
        const native = event.nativeEvent;
        const input = native instanceof InputEvent ? native : undefined;
        const message =
          refused?.inputType === input?.inputType
            ? refused?.message
            : undefined;
        const cut =
          offered !== undefined &&
          offered.inputType === input?.inputType &&
          offered.text.length > Math.max(1, input.data?.length ?? 0);
        refused = undefined;
        offered = undefined;
        if (message) {
          notUsed(cell, field, message);
          return;
        }
        if (cut) {
          notUsed(cell, field, pasteMessage);
          return;
        }
        const data = input?.data?.replace(LINE_END, "") ?? added;
        if (
          grouped &&
          (INNER_SPACE.test(added) ||
            (!text.includes(data) && INNER_SPACE.test(data)))
        ) {
          notUsed(cell, field, spaceMessage);
          return;
        }
        // The input may already have been cut to maxLength. Use the supplied
        // text to count what the browser tried to put in.
        const inserted = text.includes(data) ? data : added;
        if (
          Math.max(added.length, data.length) > 1 &&
          ((box.maxLength >= 0 && text.length > box.maxLength) ||
            !fitsEntry(
              {
                maxLength: box.maxLength,
                value: text.slice(inserted.length),
                selectionStart: 0,
                selectionEnd: 0,
              },
              data
            ) ||
            !takes(added, added.length < text.length))
        ) {
          notUsed(cell, field, pasteMessage);
          return;
        }
        change(text, edit);
      },
      onDrop: (event: DragEvent<HTMLInputElement>) =>
        refuseCut(event, event.dataTransfer.getData("text"), true),
      onPaste: (event: ClipboardEvent<HTMLInputElement>) =>
        refuseCut(event, event.clipboardData.getData("text")),
      ref: (box: HTMLInputElement | null) => {
        if (inputRef) inputRef.current = box;
        if (!box) return;
        const beforeInput = (event: InputEvent) => {
          refused = undefined;
          offered = undefined;
          const { data, inputType } = event;
          if (
            event.defaultPrevented ||
            !data ||
            !KEYBOARD_INSERTIONS.has(inputType)
          )
            return;
          // Composition and autocorrect can replace text outside the selection.
          const replacesSelection =
            inputType === "insertText" || inputType === "insertFromPaste";
          let message: string | undefined;
          if (replacesSelection && data.length > 1 && !fits(box, data)) {
            message = pasteMessage;
          } else if (grouped && INNER_SPACE.test(data.replace(LINE_END, ""))) {
            message = spaceMessage;
          }
          if (!message) {
            offered = { inputType, text: data.replace(LINE_END, "") };
            return;
          }
          if (event.cancelable) {
            event.preventDefault();
            notUsed(cell, field, message);
          } else {
            refused = { inputType, message };
          }
        };
        box.addEventListener("beforeinput", beforeInput);
        return () => {
          box.removeEventListener("beforeinput", beforeInput);
          if (inputRef) inputRef.current = null;
        };
      },
    };
  };
  const renderTable = (section: (typeof REGISTER_SECTIONS)[number]) => (
    <RegisterTable
      context={{ station: stationSettings }}
      key={section.title}
      renderValue={(column: FieldColumn, layer) => {
        const upper = layer === "upper" ? column.upper : undefined;
        const keys = upper ? [upper.key] : columnKeys(column);
        const cell = upper ? `${column.id}:upper` : column.id;
        const severity = keys
          .map((k) => issueSeverity(issues, k, cell))
          .reduce<"error" | "warning" | undefined>(
            (worst, next) =>
              worst === "error" || next === "error" ? "error" : (worst ?? next),
            undefined
          );
        const signIsOpen =
          openSigns.includes(column.id) || isMinusSign(column, values);
        if (column.computed && layer === "lower" && !signIsOpen) {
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
              value={
                cellValue(column, shown) ||
                (column.signed?.role === "sign"
                  ? `${column.signed.prefix}0`
                  : "")
              }
            />
          );
        }
        const precipIndicator = column.key === "precip_indicator";
        const weatherIndicator = column.key === "station_wx_indicator";
        let maxLength: number | undefined;
        if (precipIndicator) maxLength = 1;
        // Tens of degrees. Whole degrees ("035") fit too: the check refuses them, and
        // cutting them to "03" would save another direction without a word.
        else if (column.key === "wind_dir") maxLength = 3;
        else if (upper) maxLength = upper.maxLength ?? 4;
        else if (column.parts) maxLength = column.parts.length;
        else if (column.signed) {
          // One digit more than a group has, so that "0284" is refused and not cut to "028".
          maxLength = column.signed.role === "sign" ? 2 : 4;
        }
        const sign = !upper && column.signed?.role === "sign";
        const target = {
          cell,
          field: keys[0] ?? column.key,
          name: sign ? "sign box" : "box",
        };
        let width = "w-12";
        if (column.wide) width = "w-56 text-left";
        else if (column.size === "md") width = "w-16";
        else if (sign) width = "w-8";
        let value = cellValue(column, values);
        if (upper) value = values[upper.key] ?? "";
        else if (sign) value = signDigit(column, values);
        // What a box takes besides its length: iR one digit, a group in one piece, a
        // keyed sign with no other indicator before it. `beside`: something stays in the
        // box next to it.
        const grouped = !column.words || Boolean(upper);
        const takes = (text: string, beside: boolean) => {
          if (precipIndicator) return PRECIP_INDICATOR_DIGIT.test(text.trim());
          // Its two values are told apart by their place, so a blank would move them.
          if (column.parts && LEADING_SPACE.test(text)) return false;
          // Beside other digits a blank at an end would be inside the group. The line
          // break that a sheet adds at the end is not inserted.
          const piece = beside ? text.replace(LINE_END, "") : text.trim();
          if (grouped && INNER_SPACE.test(piece)) return false;
          return (
            !sign ||
            text.length < 2 ||
            text.startsWith(column.signed?.prefix ?? "")
          );
        };
        const entry = (
          <Input
            aria-describedby={
              [precipIndicator && precipIndicatorHint, describedBy(severity)]
                .filter(Boolean)
                .join(" ") || undefined
            }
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
            // Not for the wind direction: the number keys of a phone have no "/".
            inputMode={
              precipIndicator || weatherIndicator ? "numeric" : undefined
            }
            maxLength={maxLength}
            {...entryEvents(
              value,
              target,
              (text, edit) => {
                if (
                  precipIndicator &&
                  text &&
                  !PRECIP_INDICATOR_DIGIT.test(text)
                ) {
                  notUsed(
                    cell,
                    column.key,
                    "This box takes one digit, 0 to 4, so what was typed was not used."
                  );
                  return;
                }
                if (signIsOpen) {
                  // It stays open, so that a sign cleared by mistake can come back.
                  onOpenSign(column.id);
                }
                if (upper) {
                  onValueChange(upper.key, text);
                } else {
                  for (const [key, keyed] of cellUpdates(
                    column,
                    text,
                    values,
                    edit
                  )) {
                    onValueChange(key, keyed);
                  }
                }
                changed(cell, keys);
                if (precipIndicator && !value && text) {
                  weatherIndicatorInput.current?.focus();
                }
              },
              {
                grouped,
                takes,
                inputRef: weatherIndicator ? weatherIndicatorInput : undefined,
              }
            )}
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
      {oldHour ? null : (
        <div className="flex flex-col items-start gap-3">
          <PageHeader title="Weather Electronic Register" />
          <div className="flex flex-wrap items-center gap-2">
            <Button onClick={() => onBack()} variant="outline">
              Observation archive
            </Button>
            <Button aria-current="page">New observation</Button>
          </div>
        </div>
      )}

      <form className="flex flex-col gap-6" id={formId} onSubmit={onSubmit}>
        <fieldset
          className="m-0 flex min-w-0 flex-col gap-6 border-0 p-0"
          disabled={approval?.busy || saving}
        >
          <div className="flex flex-col gap-4">
            <div className="flex flex-col gap-4 md:flex-row-reverse md:flex-wrap md:justify-end">
              <SectionCard
                action={
                  approval?.valuesApproved ? (
                    <Badge variant="light-success">Approved</Badge>
                  ) : (
                    <Badge variant="light-info">
                      {oldHour
                        ? "Old hour · needs approval"
                        : "Draft · QC required"}
                    </Badge>
                  )
                }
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
                    {hourHint ? (
                      <dd className="text-muted-foreground text-xs">
                        {hourHint}
                      </dd>
                    ) : null}
                  </div>
                </dl>
              </SectionCard>
              {REGISTER_SECTIONS.slice(0, 1).map(renderTable)}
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
                  onClick={() => onStartEmpty?.()}
                  size="sm"
                  type="button"
                  variant="outline"
                >
                  Start {observedAt.slice(11)} UTC empty
                </Button>
              </div>
            ) : null}
            <p
              className="text-muted-foreground text-xs"
              id={precipIndicatorHint}
            >
              Enter one digit (0–4) in an empty column 5 (iR) to move to column
              6 (ix).
            </p>
            {REGISTER_SECTIONS.slice(1).map(renderTable)}
            <div className="flex flex-wrap items-start gap-4">
              <TimeMarks
                renderInput={(key, label) => (
                  <Input
                    aria-label={`Time mark: ${label}`}
                    className="h-9 w-28 text-center font-mono"
                    maxLength={16}
                    {...entryEvents(
                      values[key] ?? "",
                      { cell: key, field: key },
                      (text) => {
                        onValueChange(key, text);
                        changed(key, [key]);
                      }
                    )}
                    value={values[key] ?? ""}
                  />
                )}
                values={values}
              />
              {onSaveStationSettings || oldHour ? null : (
                <PendingSettingsNote settings={stationSettings} />
              )}
            </div>
          </div>
          <details className="text-muted-foreground text-xs">
            <summary className="cursor-pointer">
              Observation coding references
            </summary>
            <p>
              Column 11 · Enter the 10-minute mean below. The gust above is
              currently included in the SYNOP when supplied.
            </p>
            <p className="mt-2">
              Columns 5 and 22–24 · Use iR 1 for Section 1 or 2 for Section 3.
              With 3 the amount is zero, with 4 it is unavailable. Both omit the
              group.
              <RegisterReference field="precip_indicator" />
            </p>
            <p>
              Column 23 · 000 means zero, 990 means trace and 991–999 mean
              0.1–0.9 mm.
              <RegisterReference field="precip_amount" />
            </p>
            <p>
              Column 24 · tR codes 1–9 cover 6, 12, 18, 24, 1, 2, 3, 9 and 15
              hours respectively.
              <RegisterReference field="precip_period" />
            </p>
            <p>
              Column 27 · Check W1 and W2 over the preceding 6 hours at 00, 06,
              12 and 18 UTC, 3 hours at 03, 09, 15 and 21 UTC, and 1 hour at
              other hourly observations.
              <RegisterReference field="past_wx_1" />
            </p>
            <p>
              Columns 36–38 · Record where the clouds move from. Use 0 for
              stationary or absent clouds and 9 for unknown motion or invisible
              clouds.
              <RegisterReference field="s3_cloud_dir_low" />
            </p>
            <p className="mt-2">
              SYNOP groups and regional practice{" "}
              <RegisterReference field="synop" />{" "}
              <RegisterReference field="regional" />
            </p>
            <p>
              METAR and SPECI <RegisterReference field="metar_text" />
            </p>
            <p>
              Exchange formats <RegisterReference field="bufr" />{" "}
              <RegisterReference field="iwxxm" />
            </p>
          </details>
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
                  <RegisterReference code={issue.code} field={issue.field} />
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
                <p key={`${issue.cell ?? issue.field}-${issue.message}`}>
                  <strong>{FIELD_LABELS[issue.field] ?? issue.field}</strong>:{" "}
                  {issue.message}
                  <RegisterReference code={issue.code} field={issue.field} />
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
                  disabled={send.pending !== null || awaitingReplacement}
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
                    emailBlocked ? "eregister-email-reason" : undefined
                  }
                  disabled={
                    send.pending !== null ||
                    awaitingReplacement ||
                    emailBlocked !== null
                  }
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
                {saving ? "Saving…" : saveLabel}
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
              Approving saves the observation. WIS2 and email require station
              sending to be on.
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
          {canEmail && emailBlocked ? (
            <p
              className="text-muted-foreground text-xs"
              id="eregister-email-reason"
            >
              {emailBlocked}
            </p>
          ) : null}
          <SendStatus send={send} />
          {typedCopy === "kept" && (
            <p className="text-muted-foreground text-xs">
              Not saved in the register yet. What is typed here is kept in this
              browser for {station.observer}, who opened this page, and offered
              again for {KEPT_HOURS} hours after the last change.
            </p>
          )}
          {typedCopy === "elsewhere" && (
            <p className="text-destructive text-xs" role="alert">
              Another account is signed in now, so what is typed here is not
              kept and cannot be saved. Are you {station.observer}? Do not
              reload. In a new tab, ask the other person first, choose Not you?
              at the top and sign in as yourself, then come back here. Are you
              somebody else? Reload the page before you type.
            </p>
          )}
          {typedUnsure && typedCopy !== "elsewhere" && (
            <p className="text-destructive text-xs" role="alert">
              This page cannot tell who typed all of this. Check every reading
              before you save.
            </p>
          )}
          {typedCopy === "failed" && (
            <p className="text-destructive text-xs" role="alert">
              This computer cannot keep what you type. Save it before you close
              or reload this page, or write it down.
            </p>
          )}
          {saveStatus === "saved" && approval?.status !== "approved" && (
            <p className="text-muted-foreground text-xs" role="status">
              Draft saved. Approve it to mark it as accepted. WIS2 and email
              require station sending to be on.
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
            saveStatus !== "unchecked" &&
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
          {saveStatus === "archived" && (
            <p className="text-destructive text-xs" role="alert">
              Nothing was saved: the register keeps this hour as an archive
              record. Correct it on the{" "}
              <Link className="underline" href="/wxproducts/hourly/old">
                Old observations
              </Link>{" "}
              page, where another person approves the correction.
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
            onSave={onSaveStationSettings}
            settings={stationSettings}
          />
        </fieldset>
      ) : null}
      {oldHour ? null : (
        <div className="grid grid-cols-1 gap-6 xl:grid-cols-2">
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
                elements are checked).{" "}
                {copyNeedsCheck
                  ? verticalVisibilityCopyHint
                  : "Copy it, or type the report you send."}{" "}
                Differences in the report you enter are flagged.
              </p>
              <code className="bg-muted block rounded-lg px-3 py-3 font-mono text-xs wrap-break-word whitespace-pre-wrap">
                <CodedReport text={expectedMetar ?? metarPreview} />
              </code>
              {correctionInDoubt && (
                <p className="border-border border-l-warning rounded-md border border-l-4 px-3 py-2 text-xs">
                  This entry replaced an earlier one, and the register cannot
                  tell whether that one was approved. If its report already went
                  out, add COR after METAR before you send this one.
                </p>
              )}
              <div className="flex gap-2">
                <Input
                  aria-label="METAR or SPECI as sent"
                  className="font-mono text-xs"
                  disabled={approval?.busy || saving}
                  // It stands below the form and is saved with it: tied to it, a change
                  // is seen while the form waits to be sent.
                  form={formId}
                  maxLength={400}
                  name="metar_text"
                  onKeyDown={(event) => {
                    // Enter saves nothing here, as in any field outside a form.
                    if (event.key === "Enter") event.preventDefault();
                  }}
                  {...entryEvents(
                    values.metar_text ?? "",
                    { cell: "metar_text", field: "metar_text" },
                    (text) => {
                      onValueChange("metar_text", text);
                      changed("metar_text", []);
                    }
                  )}
                  placeholder="METAR TGPY 071200Z 07015KT 9999 FEW018 28/21 Q1016="
                  value={values.metar_text ?? ""}
                />
                <Button
                  disabled={copyNeedsCheck}
                  onClick={copyMetar}
                  type="button"
                  variant="outline"
                >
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
      )}
    </div>
  );
}
