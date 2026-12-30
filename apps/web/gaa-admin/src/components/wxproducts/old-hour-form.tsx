"use client";

import type { RegisterObservationRead } from "@barrelsgd/api-client";
import {
  eregisterCorrectOldHour,
  eregisterEnterOldHour,
  eregisterListRegisterObservations,
  eregisterValidateSynopObservation,
} from "@barrelsgd/api-client";
import { useSessionUser } from "@barrelsgd/auth";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { Label } from "@barrelsgd/ui/components/ui/label";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { useAccountClient } from "@/lib/page-account-client";
import { emptyForm, holdsReadings, hourOf, STATION } from "./eregister";
import { useEregisterCan } from "./eregister-access";
import { isSynopRefusal } from "./eregister-refusal";
import type { SendController } from "./eregister-send";
import type { ValidationIssue } from "./eregister-workbook";
import { ERegisterWorkbook } from "./eregister-workbook";
import { LeaveQuestion } from "./leave-question";
import {
  FIRST_OLD_DAY,
  lastOldDay,
  localText,
  nextHour,
  oldHourAt,
  refusalText,
  utcText,
} from "./old-hours";

const HOURS = Array.from({ length: 24 }, (_, hour) =>
  String(hour).padStart(2, "0")
);
const nothing = () => undefined;
/** An old hour is never sent. */
const NO_SENDS: SendController = {
  cancel: nothing,
  confirm: nothing,
  confirming: null,
  error: null,
  history: [],
  pending: null,
  repeat: false,
  request: nothing,
};

type Checked = "idle" | "checking" | "valid" | "invalid" | "error";

const MIN_REASON = 3;

/** A kept hour as the form shows it: only what is stored, no defaults of a new one. */
function storedForm(record: RegisterObservationRead): Record<string, string> {
  const form = emptyForm(null, hourOf(new Date(record.observed_at)));
  const body = (record.body ?? {}) as Record<string, unknown>;
  // The API also reads a record that keeps its values under `workbook`.
  const nested = body.workbook;
  const values = nested && typeof nested === "object" ? nested : body;
  return Object.fromEntries([
    ...Object.keys(form).map((key) => [key, ""]),
    ...Object.entries(values).filter(([, value]) => typeof value === "string"),
  ]);
}

/** Choose the full date first, then the register's own form for that hour. */
export function OldHourForm() {
  const [day, setDay] = useState("");
  const [hour, setHour] = useState("12");
  const [at, setAt] = useState<Date | null>(null);
  const [record, setRecord] = useState<RegisterObservationRead | null>(null);
  const [looking, setLooking] = useState(false);
  const [problem, setProblem] = useState<string | null>(null);
  const client = useAccountClient();
  const can = useEregisterCan();
  const [message, setMessage] = useState<string | null>(null);
  const chosen = oldHourAt(day, hour);
  const inRange =
    chosen !== null && day >= FIRST_OLD_DAY && day <= lastOldDay();

  /** An empty form for a new hour, or the kept hour to correct. */
  async function open(hourAt: Date, afterSave = false) {
    setLooking(true);
    setProblem(null);
    if (!afterSave) setMessage(null);
    try {
      const { data } = await eregisterListRegisterObservations({
        client,
        query: {
          kind: "SYNOP",
          limit: 1,
          observed_at: hourAt.toISOString(),
          state: "draft,qc_pending,accepted,historical",
          station_id: STATION.number,
        },
        throwOnError: false,
      });
      const held = data?.observations[0];
      if (!data) {
        setProblem("The register did not answer. Try again.");
      } else if (held && afterSave) {
        // Typing goes on with the hours that are missing: this one is there.
        setMessage(
          (saved) =>
            `${saved} The register has the next hour, ${utcText(hourAt)}, already.`
        );
      } else if (held && held.state !== "historical") {
        setProblem(
          "The register has this hour as a daily entry, not as an archive record. Nothing was opened."
        );
      } else if (held && !can("eregister.observations.correct")) {
        setProblem(
          "The register has this hour already, and your account cannot correct it."
        );
      } else {
        setRecord(held ?? null);
        setAt(hourAt);
      }
    } catch {
      setProblem("The register did not answer. Try again.");
    }
    setLooking(false);
  }

  if (at) {
    return (
      <OldHourEntry
        at={at}
        key={at.toISOString()}
        message={message}
        onLeave={() => {
          setMessage(null);
          setAt(null);
        }}
        onSaved={() => {
          if (record) {
            setMessage(
              `The correction of ${utcText(at)} waits for another person to approve it. Until then the hour stays as it was.`
            );
            setAt(null);
            return;
          }
          setMessage(
            `${utcText(at)} is saved and waits for another person to approve it.`
          );
          const next = nextHour(at);
          setDay(next.toISOString().slice(0, 10));
          setHour(hourOf(next).time_utc);
          setAt(null);
          if (next.toISOString().slice(0, 10) <= lastOldDay()) {
            void open(next, true);
          }
        }}
        record={record}
      />
    );
  }
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (inRange && !looking) void open(chosen);
      }}
    >
      {message ? <p role="status">{message}</p> : null}
      <div className="flex flex-wrap items-end gap-3">
        <div className="space-y-1">
          <Label htmlFor="old-day">Date (UTC)</Label>
          <Input
            id="old-day"
            max={lastOldDay()}
            min={FIRST_OLD_DAY}
            onChange={(event) => setDay(event.target.value)}
            required
            type="date"
            value={day}
          />
        </div>
        <div className="space-y-1">
          <Label htmlFor="old-hour">Hour (UTC)</Label>
          <NativeSelect
            id="old-hour"
            onChange={(event) => setHour(event.target.value)}
            value={hour}
          >
            {HOURS.map((value) => (
              <NativeSelectOption key={value} value={value}>
                {value}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </div>
        <Button disabled={!inRange || looking} type="submit">
          {looking ? "Opening…" : "Open this hour"}
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        {chosen
          ? `${utcText(chosen)} is ${localText(chosen)} in Grenada.`
          : "The register uses UTC, which is 4 hours ahead of Grenada."}{" "}
        An archive hour that the register has already opens for a correction.
      </p>
      {problem ? (
        <p className="text-destructive text-sm" role="alert">
          {problem}
        </p>
      ) : null}
    </form>
  );
}

function OldHourEntry({
  at,
  message,
  onLeave,
  onSaved,
  record,
}: {
  at: Date;
  /** What came of the hour before this one. */
  message: string | null;
  onLeave: () => void;
  onSaved: () => void;
  /** The archive record to correct; null for a new hour. */
  record: RegisterObservationRead | null;
}) {
  const user = useSessionUser();
  const client = useAccountClient();
  const [stored] = useState(() => (record ? storedForm(record) : null));
  const [values, setValues] = useState(
    () => stored ?? emptyForm(null, hourOf(at))
  );
  const [reason, setReason] = useState("");
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [checked, setChecked] = useState<Checked>("idle");
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [openSigns, setOpenSigns] = useState<readonly string[]>([]);
  // A check that ends after an edit says nothing about what is typed now.
  const edits = useRef(0);
  const typed = stored
    ? reason !== "" ||
      Object.entries(values).some(([key, value]) => value !== stored[key])
    : holdsReadings(values);

  async function check() {
    const edit = edits.current;
    setChecked("checking");
    try {
      const { data } = await eregisterValidateSynopObservation({
        body: {
          // A correction may have an old date; this is only asked, not saved.
          is_correction: true,
          observed_at: at.toISOString(),
          workbook: values,
        },
        client,
        throwOnError: false,
      });
      if (edit !== edits.current) return;
      setIssues(data?.issues ?? []);
      if (data) setChecked(data.valid ? "valid" : "invalid");
      else setChecked("error");
    } catch {
      if (edit === edits.current) setChecked("error");
    }
  }

  function send() {
    if (!record) {
      return eregisterEnterOldHour({
        body: { observed_at: at.toISOString(), workbook: values },
        client,
        throwOnError: false,
      });
    }
    return eregisterCorrectOldHour({
      body: {
        observation_id: record.id,
        reason,
        updated_at: record.updated_at,
        workbook: values,
      },
      client,
      throwOnError: false,
    });
  }

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    if (record && reason.trim().length < MIN_REASON) {
      setRefused("Say why the hour is corrected, above the form.");
      return;
    }
    setSaving(true);
    setRefused(null);
    try {
      const { error, response } = await send();
      if (response?.ok) {
        onSaved();
        return;
      }
      if (isSynopRefusal(error)) {
        setIssues(error.detail.issues);
        setChecked("invalid");
      }
      setRefused(
        refusalText(
          error,
          response?.status,
          "The hour was not saved. Try again."
        )
      );
    } catch {
      setRefused(
        "No answer came, so it is not certain that the hour was saved. Send it again: an hour that waits already is never saved twice."
      );
    } finally {
      setSaving(false);
    }
  }

  return (
    <div className="flex flex-col gap-4">
      {typed ? <LeaveQuestion what={`the hour ${utcText(at)}`} /> : null}
      {message ? (
        <p className="rounded-lg border px-4 py-3 text-sm" role="status">
          {message}
        </p>
      ) : null}
      <div className="flex flex-wrap items-center gap-3">
        <h2 className="text-heading-sm font-semibold">
          {utcText(at)} ({localText(at)} in Grenada)
        </h2>
        <Button disabled={saving} onClick={onLeave} size="sm" variant="outline">
          {typed
            ? "Drop this entry and choose another hour"
            : "Choose another hour"}
        </Button>
      </div>
      <p className="text-muted-foreground max-w-prose text-sm">
        {record
          ? "The register has this hour already. Change what is wrong and leave the rest. The hour stays as it is until another person approves the correction."
          : "Type what the paper register shows and leave empty what it does not have. Today's pressure amounts of the station are not used."}
      </p>
      {record ? (
        <div className="grid max-w-prose gap-1.5">
          <Label htmlFor="old-hour-correction-reason">
            Reason for the correction (required)
          </Label>
          <Textarea
            id="old-hour-correction-reason"
            maxLength={1000}
            onChange={(event) => {
              setReason(event.target.value);
              setRefused(null);
            }}
            rows={2}
            value={reason}
          />
        </div>
      ) : null}
      <ERegisterWorkbook
        canEmail={false}
        canPublish={false}
        issues={issues}
        metarPreview=""
        observedAt={at.toISOString().slice(0, 16)}
        oldHour
        onBack={onLeave}
        onCloseQuestions={nothing}
        onOpenSign={(column) =>
          setOpenSigns((open) => [...new Set([...open, column])])
        }
        onSubmit={save}
        onValidate={check}
        onValidationIssuesChange={setIssues}
        onValidationStateChange={setChecked}
        onValueChange={(key, value) => {
          edits.current += 1;
          setChecked("idle");
          setRefused(null);
          setValues((current) => ({ ...current, [key]: value }));
        }}
        openSigns={openSigns}
        saveStatus={saving ? "saving" : "idle"}
        send={NO_SENDS}
        station={{
          ...STATION,
          observer: user.full_name || user.email || "Signed-in user",
        }}
        validationStatus={checked}
        values={values}
      />
      {refused ? (
        <p className="text-destructive text-sm" role="alert">
          {refused}
        </p>
      ) : null}
    </div>
  );
}
