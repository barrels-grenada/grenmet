"use client";

import {
  eregisterEnterOldHour,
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
import type { FormEvent } from "react";
import { useEffect, useRef, useState } from "react";
import { useAccountClient } from "@/lib/page-account-client";
import { emptyForm, holdsReadings, hourOf, STATION } from "./eregister";
import { isSynopRefusal } from "./eregister-refusal";
import type { SendController } from "./eregister-send";
import type { ValidationIssue } from "./eregister-workbook";
import { ERegisterWorkbook } from "./eregister-workbook";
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

/** Choose the full date first, then the register's own form for that hour. */
export function OldHourForm() {
  const [day, setDay] = useState("");
  const [hour, setHour] = useState("12");
  const [at, setAt] = useState<Date | null>(null);
  const [message, setMessage] = useState<string | null>(null);
  const chosen = oldHourAt(day, hour);
  const inRange =
    chosen !== null && day >= FIRST_OLD_DAY && day <= lastOldDay();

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
          setMessage(
            `${utcText(at)} is saved and waits for another person to approve it.`
          );
          const next = nextHour(at);
          setDay(next.toISOString().slice(0, 10));
          setHour(hourOf(next).time_utc);
          setAt(next.toISOString().slice(0, 10) <= lastOldDay() ? next : null);
        }}
      />
    );
  }
  return (
    <form
      className="flex flex-col items-start gap-3"
      onSubmit={(event) => {
        event.preventDefault();
        if (inRange) setAt(chosen);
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
        <Button disabled={!inRange} type="submit">
          Open this hour
        </Button>
      </div>
      <p className="text-muted-foreground text-sm">
        {chosen
          ? `${utcText(chosen)} is ${localText(chosen)} in Grenada.`
          : "The register uses UTC, which is 4 hours ahead of Grenada."}
      </p>
    </form>
  );
}

function OldHourEntry({
  at,
  message,
  onLeave,
  onSaved,
}: {
  at: Date;
  /** What came of the hour before this one. */
  message: string | null;
  onLeave: () => void;
  onSaved: () => void;
}) {
  const user = useSessionUser();
  const client = useAccountClient();
  const [values, setValues] = useState(() => emptyForm(null, hourOf(at)));
  const [issues, setIssues] = useState<ValidationIssue[]>([]);
  const [checked, setChecked] = useState<Checked>("idle");
  const [saving, setSaving] = useState(false);
  const [refused, setRefused] = useState<string | null>(null);
  const [openSigns, setOpenSigns] = useState<readonly string[]>([]);
  // A check that ends after an edit says nothing about what is typed now.
  const edits = useRef(0);
  const typed = holdsReadings(values);

  useEffect(() => {
    if (!typed) return;
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [typed]);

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

  async function save(event: FormEvent) {
    event.preventDefault();
    if (saving) return;
    setSaving(true);
    setRefused(null);
    try {
      const { error, response } = await eregisterEnterOldHour({
        body: { observed_at: at.toISOString(), workbook: values },
        client,
        throwOnError: false,
      });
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
      <p className="text-muted-foreground text-sm">
        Type what the paper register shows and leave empty what it does not
        have. Today's pressure amounts of the station are not used.
      </p>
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
