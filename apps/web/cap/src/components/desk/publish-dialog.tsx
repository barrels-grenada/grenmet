"use client";

import type { CapAlertPublic, CapInfoPublic } from "@barrelsgd/api-client";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogTitle,
} from "@barrelsgd/ui/components/ui/alert-dialog";
import { Label } from "@barrelsgd/ui/components/ui/label";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import { useId, useRef, useState } from "react";
import { grenadaTime } from "@/components/desk/desk-panels";
import { levelWords } from "@/lib/desk/board";
import type { PublishStep } from "@/lib/desk/publish-steps";

/** Where the focus goes when a dialog closes. */
export type FinalFocus = () => HTMLElement | null;

const DRILLS = new Set<CapAlertPublic["status"]>(["Exercise", "Test"]);

/** An Exercise or a Test. */
export function isPractice(alert: CapAlertPublic): boolean {
  return DRILLS.has(alert.status);
}

/** Whether messages about this warning leave the service. */
export function goesPublic(alert: CapAlertPublic): boolean {
  return alert.status === "Actual" && alert.scope === "Public";
}

/**
 * What publishing this warning does, in one line. Only Actual and Public goes
 * out: the API queues no channel for anything else and keeps it off the CAP
 * feeds (`src/cap/tasks.py`, `publish/dispatch.py`, `public_queries.py`).
 */
function reach(alert: CapAlertPublic, emergency: boolean): string {
  if (DRILLS.has(alert.status)) {
    return emergency
      ? "Practice: nobody outside the service is notified"
      : "Practice: nobody is notified";
  }
  if (alert.status !== "Actual") return "Not shown to the public";
  return alert.scope === "Public"
    ? "This goes to the public now"
    : `Not published to the public (${alert.scope})`;
}

/**
 * An emergency publish goes ahead with a CAP format or signing problem and
 * tells the duty supervisor, whatever the status is.
 */
function audience(alert: CapAlertPublic, emergency: boolean): string {
  const nobody = emergency
    ? "Nobody outside the service is told"
    : "Nobody is told";
  if (DRILLS.has(alert.status) && alert.scope === "Public") {
    return `${nobody}. The weather website can show it, marked as a drill.`;
  }
  if (alert.status !== "Actual") {
    return `${nobody}, and no public page shows it.`;
  }
  return alert.scope === "Public"
    ? "Everyone: the public website and feeds, email and browser subscribers, connected partner systems and weather service staff."
    : "Weather service staff. It does not go to the public website or to subscribers.";
}

/** The status first and large: the words carry it, the colour only helps. */
function ReachBanner({
  alert,
  emergency = false,
  goesOut,
}: {
  readonly alert: CapAlertPublic;
  readonly emergency?: boolean;
  readonly goesOut: boolean;
}) {
  const live = goesOut && goesPublic(alert);
  return (
    <AlertDialogDescription
      className={
        live
          ? "border-destructive bg-destructive/10 text-destructive rounded-lg border-2 p-3 text-lg font-bold"
          : "border-border bg-muted text-foreground rounded-lg border-2 p-3 text-lg font-bold"
      }
    >
      {goesOut ? reach(alert, emergency) : "Nothing goes out yet"}
    </AlertDialogDescription>
  );
}

/** One line of a summary. Line breaks of a typed text stay. */
export function Fact({
  children,
  term,
}: {
  readonly children: React.ReactNode;
  readonly term: string;
}) {
  return (
    <div className="grid grid-cols-[7rem_minmax(0,1fr)] gap-2">
      <dt className="text-muted-foreground font-medium">{term}</dt>
      <dd className="break-words whitespace-pre-line">{children}</dd>
    </div>
  );
}

function InfoFacts({ info }: { readonly info: CapInfoPublic }) {
  return (
    <>
      <Fact term="Warning">{info.headline}</Fact>
      <Fact term="Level">{levelWords(info).words}</Fact>
      <Fact term="Areas">
        {(info.areas ?? []).map((area) => area.area_desc).join("; ") || "None"}
      </Fact>
      <Fact term="Starts">
        {info.effective ? grenadaTime(info.effective) : "When it is published"}
      </Fact>
      {info.onset && info.onset !== info.effective ? (
        <Fact term="Expected from">{grenadaTime(info.onset)}</Fact>
      ) : null}
      <Fact term="Expires">{grenadaTime(info.expires)}</Fact>
    </>
  );
}

const MESSAGE_WORDS: Partial<Record<CapAlertPublic["msg_type"], string>> = {
  Cancel: "Cancel: withdraws",
  Update: "Update: replaces",
};

/** A message about earlier warnings says which ones; a new warning says nothing. */
function MessageFact({ alert }: { readonly alert: CapAlertPublic }) {
  if (alert.msg_type === "Alert") return null;
  const references = alert.references ?? [];
  return (
    <Fact term="Message">
      {MESSAGE_WORDS[alert.msg_type] ?? `${alert.msg_type}: about`}{" "}
      {references
        .map(
          (reference) =>
            `the warning sent ${grenadaTime(reference.sent)} (${reference.identifier})`
        )
        .join("; ") || "no earlier warning"}
    </Fact>
  );
}

function Summary({
  alert,
  emergency = false,
  goesOut,
}: {
  readonly alert: CapAlertPublic;
  readonly emergency?: boolean;
  readonly goesOut: boolean;
}) {
  return (
    <dl className="text-body-sm space-y-1.5">
      <Fact term="Status">{alert.status}</Fact>
      <MessageFact alert={alert} />
      {(alert.info ?? []).map((info) => (
        <InfoFacts info={info} key={info.id} />
      ))}
      {alert.note ? <Fact term="Public note">{alert.note}</Fact> : null}
      {goesOut ? (
        <Fact term="Who will get it">{audience(alert, emergency)}</Fact>
      ) : null}
    </dl>
  );
}

function CheckNotes({
  notes,
  title,
}: {
  readonly notes: readonly string[];
  readonly title: string;
}) {
  if (notes.length === 0) return null;
  return (
    <div className="text-body-sm">
      <p className="font-medium">{title}</p>
      <ul className="list-disc pl-5">
        {[...new Set(notes)].map((text) => (
          <li key={text}>{text}</li>
        ))}
      </ul>
    </div>
  );
}

function Tick({
  checked,
  children,
  onChange,
}: {
  readonly checked: boolean;
  readonly children: React.ReactNode;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <label className="text-body-sm flex min-h-11 items-center gap-3 rounded-lg border p-3 font-medium">
      <input
        checked={checked}
        className="size-5 shrink-0"
        onChange={(event) => onChange(event.target.checked)}
        type="checkbox"
      />
      <span>{children}</span>
    </label>
  );
}

function ImportTick({
  checked,
  onChange,
}: {
  readonly checked: boolean;
  readonly onChange: (checked: boolean) => void;
}) {
  return (
    <Tick checked={checked} onChange={onChange}>
      I have checked this imported alert against its source and it is right to
      publish it as ours.
    </Tick>
  );
}

function Actions({
  blocked,
  destructive,
  label,
  onConfirm,
}: {
  readonly blocked: string | null;
  readonly destructive: boolean;
  readonly label: string;
  readonly onConfirm: () => void;
}) {
  const id = useId();
  return (
    <AlertDialogFooter className="sm:items-center">
      {blocked ? (
        <p className="text-body-sm text-foreground" id={id}>
          {blocked}
        </p>
      ) : null}
      <AlertDialogCancel>Go back</AlertDialogCancel>
      <AlertDialogAction
        aria-describedby={blocked ? id : undefined}
        disabled={blocked !== null}
        onClick={onConfirm}
        variant={destructive ? "destructive" : "default"}
      >
        {label}
      </AlertDialogAction>
    </AlertDialogFooter>
  );
}

/** Wide enough for the summary, and it scrolls on a small phone. */
export const CONTENT =
  "max-h-[calc(100dvh-2rem)] overflow-y-auto data-[size=default]:max-w-[calc(100%-2rem)] data-[size=default]:sm:max-w-lg";

const WORDS: Record<string, { action: string; title: string }> = {
  approve: { action: "Approve now", title: "Approve this warning?" },
  chain: {
    action: "Approve and publish now",
    title: "Approve and publish this warning?",
  },
  publish: { action: "Publish now", title: "Publish this warning?" },
  submit: {
    action: "Send for review",
    title: "Ask a colleague to review this warning?",
  },
};

function wordsFor(steps: readonly PublishStep[]) {
  const [only] = steps;
  return WORDS[steps.length > 1 ? "chain" : (only ?? "publish")];
}

type Labels = Partial<Record<CapAlertPublic["msg_type"], string>>;

const PRACTICE_LABEL: Labels = {
  Alert: "Publish practice warning",
  Cancel: "Publish practice cancellation",
  Update: "Publish practice update",
};
const REAL_LABEL: Labels = {
  Alert: "Publish real warning",
  Cancel: "Publish real cancellation",
  Update: "Publish real update",
};

/** The last button names what goes out: practice, or the real thing. */
function publishLabel(alert: CapAlertPublic): string | undefined {
  if (isPractice(alert)) return PRACTICE_LABEL[alert.msg_type];
  return goesPublic(alert) ? REAL_LABEL[alert.msg_type] : undefined;
}

const PUBLIC_EFFECT: Labels = {
  Cancel: "It withdraws an earlier warning.",
  Update: "It replaces an earlier warning.",
};

function partWords(info: CapInfoPublic): string {
  const areas = (info.areas ?? []).map((area) => area.area_desc).join(", ");
  const from = info.effective ? grenadaTime(info.effective) : "now";
  const until = info.expires ? grenadaTime(info.expires) : "further notice";
  return `${levelWords(info).words}, ${areas || "no area"}, from ${from} until ${until}`;
}

/** The facts to stand for before a real warning goes out. */
function realFacts(alert: CapAlertPublic): string {
  // A withdrawal names no level here: it would read like a warning that starts.
  const parts =
    alert.msg_type === "Cancel"
      ? ""
      : (alert.info ?? []).map(partWords).join("; ");
  return [
    "This is real.",
    PUBLIC_EFFECT[alert.msg_type],
    parts ? `The public gets: ${parts}.` : "The public is told.",
  ]
    .filter(Boolean)
    .join(" ");
}

/**
 * The one dialog before a step: what the warning is, one tick, one button. The
 * tick lives in the open dialog, so closing it forgets the tick.
 */
export function StepDialog({
  alert,
  finalFocus,
  notes,
  onClose,
  onConfirm,
  selfApproving,
  steps,
}: {
  readonly alert: CapAlertPublic;
  readonly finalFocus: FinalFocus;
  /** What the check asks the forecaster to look at. */
  readonly notes: readonly string[];
  readonly onClose: () => void;
  readonly onConfirm: (importConfirmed: boolean) => void;
  readonly selfApproving: boolean;
  /** The steps to take; null while the dialog is closed. */
  readonly steps: readonly PublishStep[] | null;
}) {
  const words = wordsFor(steps ?? []);
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
      open={steps !== null}
    >
      <AlertDialogContent className={CONTENT} finalFocus={finalFocus}>
        <AlertDialogTitle>{words?.title}</AlertDialogTitle>
        {steps ? (
          <StepForm
            action={words?.action ?? ""}
            alert={alert}
            goesOut={steps.includes("publish")}
            notes={notes}
            onConfirm={onConfirm}
            selfApproving={selfApproving && steps.includes("approve")}
          />
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

/** A tick is for the text it was given for: another text on the page clears it. */
function useTick(alert: CapAlertPublic) {
  const [tickedFor, setTickedFor] = useState<string | null>(null);
  const version = alert.content_version ?? alert.updated_at;
  return [
    tickedFor === version,
    (checked: boolean) => setTickedFor(checked ? version : null),
  ] as const;
}

function StepForm({
  action,
  alert,
  goesOut,
  notes,
  onConfirm,
  selfApproving,
}: {
  readonly action: string;
  readonly alert: CapAlertPublic;
  readonly goesOut: boolean;
  readonly notes: readonly string[];
  readonly onConfirm: (importConfirmed: boolean) => void;
  readonly selfApproving: boolean;
}) {
  const [checked, setChecked] = useTick(alert);
  const [importChecked, setImportChecked] = useTick(alert);
  const askImport = goesOut && Boolean(alert.import_source);
  // Practice reaches nobody, so this dialog and its button are enough.
  const askTick = !(goesOut && isPractice(alert));
  const ready = (checked || !askTick) && (importChecked || !askImport);
  return (
    <>
      <ReachBanner alert={alert} goesOut={goesOut} />
      <Summary alert={alert} goesOut={goesOut} />
      <CheckNotes notes={notes} title="The check asks you to look at:" />
      {selfApproving ? (
        <p className="text-body-sm">
          You are approving your own warning. A colleague reviews it afterwards.
        </p>
      ) : null}
      {askTick ? (
        <Tick checked={checked} onChange={setChecked}>
          {goesOut && goesPublic(alert)
            ? realFacts(alert)
            : "I have checked this warning"}
        </Tick>
      ) : null}
      {askImport ? (
        <ImportTick checked={importChecked} onChange={setImportChecked} />
      ) : null}
      <Actions
        blocked={ready ? null : tickFirst(askImport && askTick)}
        destructive={goesOut && alert.status === "Actual"}
        label={(goesOut ? publishLabel(alert) : undefined) ?? action}
        onConfirm={() => onConfirm(importChecked)}
      />
    </>
  );
}

function tickFirst(both: boolean): string {
  return both ? "Tick both boxes first" : "Tick the box first";
}

/**
 * Emergency publish: the reason and one button. It does not wait for the check
 * and shows its problems only as information; the API decides.
 */
export function EmergencyDialog({
  alert,
  finalFocus,
  notice,
  note,
  onClose,
  onConfirm,
  onReason,
  open,
  problems,
  reason,
}: {
  readonly alert: CapAlertPublic;
  readonly finalFocus: FinalFocus;
  /** What the public loses until the start of this Update; it blocks nothing. */
  readonly notice: string | null;
  /** Typed in the review section; this step has only its reason to record. */
  readonly note: string;
  readonly onClose: () => void;
  readonly onConfirm: (importConfirmed: boolean) => void;
  readonly onReason: (reason: string) => void;
  readonly open: boolean;
  readonly problems: readonly string[];
  readonly reason: string;
}) {
  const reasonRef = useRef<HTMLTextAreaElement>(null);
  return (
    <AlertDialog
      onOpenChange={(next) => {
        if (!next) onClose();
      }}
      open={open}
    >
      <AlertDialogContent
        className={CONTENT}
        finalFocus={finalFocus}
        initialFocus={reasonRef}
      >
        <AlertDialogTitle>Emergency publish without approval?</AlertDialogTitle>
        {open ? (
          <EmergencyForm
            alert={alert}
            note={note}
            notice={notice}
            onConfirm={onConfirm}
            onReason={onReason}
            problems={problems}
            reason={reason}
            reasonRef={reasonRef}
          />
        ) : null}
      </AlertDialogContent>
    </AlertDialog>
  );
}

function EmergencyForm({
  alert,
  notice,
  note,
  onConfirm,
  onReason,
  problems,
  reason,
  reasonRef,
}: {
  readonly alert: CapAlertPublic;
  readonly notice: string | null;
  readonly note: string;
  readonly onConfirm: (importConfirmed: boolean) => void;
  readonly onReason: (reason: string) => void;
  readonly problems: readonly string[];
  readonly reason: string;
  readonly reasonRef: React.RefObject<HTMLTextAreaElement | null>;
}) {
  const id = useId();
  const [importChecked, setImportChecked] = useTick(alert);
  const askImport = Boolean(alert.import_source);
  let blocked: string | null = null;
  if (!reason.trim()) blocked = "Write the reason first";
  else if (askImport && !importChecked) blocked = "Tick the box first";
  return (
    <>
      <ReachBanner alert={alert} emergency goesOut />
      <Summary alert={alert} emergency goesOut />
      {notice ? (
        <p className="border-warning bg-warning-soft text-warning-soft-foreground text-body-sm rounded-lg border p-3 font-medium">
          {notice}
        </p>
      ) : null}
      <CheckNotes
        notes={problems}
        title="The check found problems, so this may be refused:"
      />
      <div className="space-y-2">
        <Label htmlFor={id}>
          Why it cannot wait (kept in the audit history)
        </Label>
        <Textarea
          id={id}
          maxLength={2000}
          onChange={(event) => onReason(event.target.value)}
          ref={reasonRef}
          value={reason}
        />
      </div>
      {note ? (
        <div className="text-body-sm space-y-1">
          <p>
            Your note is not recorded with an emergency publish. Add what
            matters to the reason.
          </p>
          <dl>
            <Fact term="Your note">{note}</Fact>
          </dl>
        </div>
      ) : null}
      <p className="text-body-sm">
        If someone changed this warning after you opened it, it does not go out
        and you can read the new text. If the desk cannot read the saved warning
        within 3 seconds, or cannot compare it,{" "}
        {alert.content_version
          ? "only the warning service checks this."
          : "nobody checks this: read the warning once more before you confirm."}
      </p>
      {askImport ? (
        <ImportTick checked={importChecked} onChange={setImportChecked} />
      ) : null}
      <Actions
        blocked={blocked}
        destructive
        label="Confirm emergency publish"
        onConfirm={() => onConfirm(importChecked)}
      />
    </>
  );
}
