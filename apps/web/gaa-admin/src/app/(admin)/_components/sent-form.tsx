"use client";

import type {
  ReportChannel,
  ReportKind,
  SentReportPublic,
} from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldError,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  NativeSelect,
  NativeSelectOption,
} from "@barrelsgd/ui/components/ui/native-select";
import { cn } from "@barrelsgd/ui/lib/utils";
import { useId, useState, useTransition } from "react";
import { useLeaveQuestion } from "@/lib/leave-question";
import { useNamedAction } from "@/lib/page-account-client";
import { grenadaClock, grenadaDate } from "@/lib/shift/clock";
import { lastTime, newestEntry, zulu } from "@/lib/shift/sent-reports";
import { recordSent } from "./sent-actions";

export interface SendableReport {
  forAt: string;
  kind: ReportKind;
  label: string;
}

const CHANNELS: Record<ReportChannel, string> = {
  edis: "Email to EDIS",
  atc: "Air traffic control",
  other: "Another way",
};
/** High enough for a finger. */
const TOUCH = "h-11";
const NEW_SPECI = "SPECI";
/** Longer ago than the shift before began: the time typed is still to come. */
const OLDEST_SPECI = 18 * 3_600_000;
/** Longer ago than this, or on another day, a typed time is asked about once. */
const RECENT = 3 * 3_600_000;

const full = (at: Date) => `${grenadaDate(at)}, ${grenadaClock(at)}`;

function isDoubtful(at: Date, now: Date): boolean {
  return (
    grenadaDate(at) !== grenadaDate(now) ||
    now.getTime() - at.getTime() > RECENT
  );
}

function History({ entries }: { entries: SentReportPublic[] }) {
  if (entries.length === 0) return null;
  return (
    <ul className="text-muted-foreground space-y-1 text-xs">
      {entries.map((entry) => (
        <li key={entry.id}>
          {entry.sent_at
            ? `Sent ${grenadaClock(new Date(entry.sent_at))}`
            : "Not sent after all"}
          {`, recorded ${grenadaClock(new Date(entry.created_at))}`}
          {entry.created_by_name ? ` by ${entry.created_by_name}` : ""}
          {entries.some((later) => later.replaces_id === entry.id)
            ? " (corrected below)"
            : ""}
        </li>
      ))}
    </ul>
  );
}

/** Says by hand that a report was sent, or corrects what was said. */
export function SentForm({
  reports,
  sent,
}: {
  /** The reports to choose from, the one that most needs an entry on top. */
  reports: SendableReport[];
  sent: SentReportPublic[];
}) {
  const id = useId();
  const [chosen, setChosen] = useState("");
  const [channel, setChannel] = useState<ReportChannel>("edis");
  const [speci, setSpeci] = useState("");
  const [time, setTime] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [question, setQuestion] = useState<{
    sentAt: Date | null;
    text: string;
  } | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  const typed = (chosen === NEW_SPECI && speci !== "") || time !== "";

  useLeaveQuestion(typed);

  const keyOf = (report: SendableReport) => `${report.kind} ${report.forAt}`;
  const picked = reports.find((report) => keyOf(report) === chosen);
  const isNew = chosen === NEW_SPECI;
  const speciAt = isNew ? lastTime(speci, new Date()) : null;
  const sentAtTyped = lastTime(time, new Date());
  const kind: ReportKind = picked?.kind ?? "SPECI";
  const forAt = picked ? new Date(picked.forAt) : speciAt;
  const entries = sent.filter(
    (entry) =>
      forAt &&
      entry.kind === kind &&
      entry.channel === channel &&
      Date.parse(entry.for_at) === forAt.getTime()
  );
  const newest = forAt ? newestEntry(sent, kind, forAt, channel) : null;

  /** What was typed and would be stored under another day or hours ago. */
  function doubts(sentAt: Date | null, now: Date): string[] {
    const found: string[] = [];
    if (isNew && forAt && isDoubtful(forAt, now)) {
      found.push(`SPECI ${zulu(forAt)} is of ${full(forAt)}.`);
    }
    if (sentAt && isDoubtful(sentAt, now)) {
      found.push(`It was sent on ${full(sentAt)}.`);
    }
    return found;
  }

  function record(sentAt: Date | null, sure = false) {
    setSaved(false);
    setQuestion(null);
    if (!forAt) {
      setError("Choose the report, and give the time of a new SPECI.");
      return;
    }
    if (isNew && Date.now() - forAt.getTime() > OLDEST_SPECI) {
      setError(
        "That time has not come yet today. Check the time of the SPECI."
      );
      return;
    }
    setError(null);
    const doubtful = sure ? [] : doubts(sentAt, new Date());
    if (doubtful.length > 0) {
      setQuestion({
        sentAt,
        text: `${doubtful.join(" ")} An entry cannot be deleted. Is that right?`,
      });
      return;
    }
    start(async () => {
      const outcome = await named((account) =>
        recordSent(account, {
          channel,
          for_at: forAt.toISOString(),
          kind,
          replaces_id: newest?.id ?? null,
          sent_at: sentAt?.toISOString() ?? null,
        })
      ).catch(() => ({
        error:
          "The connection dropped. Reload the page and look before you try again.",
      }));
      if ("error" in outcome) {
        setError(outcome.error);
        return;
      }
      setSaved(true);
      // An empty form again: a value left behind keeps the page from refreshing.
      setChosen("");
      setChannel("edis");
      setSpeci("");
      setTime("");
    });
  }

  return (
    <details className="rounded-md border px-3">
      <summary className="focus-visible:ring-ring cursor-pointer rounded-sm py-3 text-sm font-medium outline-none focus-visible:ring-2">
        Record a report that was sent
      </summary>
      <form
        className="space-y-3 pb-3"
        data-unsent={typed ? "" : undefined}
        onSubmit={(event) => {
          event.preventDefault();
          const at = lastTime(time, new Date());
          if (at) record(at);
          else setError("Give the time it was sent, such as 14:05.");
        }}
      >
        <p className="text-muted-foreground text-xs">
          Only for a report that is not seen outside, or to note that air
          traffic control got it. This sends nothing.
        </p>
        <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
          <Field>
            <FieldLabel htmlFor={`${id}-report`}>Report</FieldLabel>
            <NativeSelect
              className="[&_select]:h-11"
              id={`${id}-report`}
              onChange={(event) => {
                setChosen(event.target.value);
                // They belong to the report before.
                setChannel("edis");
                setTime("");
                setError(null);
                setQuestion(null);
                setSaved(false);
              }}
              required
              value={chosen}
            >
              <NativeSelectOption value="">Choose a report</NativeSelectOption>
              {reports.map((report) => (
                <NativeSelectOption key={keyOf(report)} value={keyOf(report)}>
                  {report.label}
                </NativeSelectOption>
              ))}
              <NativeSelectOption value={NEW_SPECI}>
                Another SPECI
              </NativeSelectOption>
            </NativeSelect>
          </Field>
          {isNew ? (
            <Field>
              <FieldLabel htmlFor={`${id}-speci`}>Time of the SPECI</FieldLabel>
              <Input
                aria-describedby={`${id}-speci-hint`}
                className={TOUCH}
                id={`${id}-speci`}
                onChange={(event) => {
                  setSpeci(event.target.value);
                  setQuestion(null);
                }}
                required
                type="time"
                value={speci}
              />
              <FieldDescription id={`${id}-speci-hint`}>
                Grenada time, four hours behind the Z time in the report
                {speciAt
                  ? `. This is SPECI ${zulu(speciAt)} of ${full(speciAt)}`
                  : ""}
              </FieldDescription>
            </Field>
          ) : null}
          <Field>
            <FieldLabel htmlFor={`${id}-channel`}>How</FieldLabel>
            <NativeSelect
              className="[&_select]:h-11"
              id={`${id}-channel`}
              onChange={(event) => {
                setChannel(event.target.value as ReportChannel);
                setQuestion(null);
              }}
              value={channel}
            >
              {Object.entries(CHANNELS).map(([value, label]) => (
                <NativeSelectOption key={value} value={value}>
                  {label}
                </NativeSelectOption>
              ))}
            </NativeSelect>
          </Field>
          <Field>
            <FieldLabel htmlFor={`${id}-time`}>Time it was sent</FieldLabel>
            <Input
              aria-describedby={`${id}-time-hint`}
              className={TOUCH}
              id={`${id}-time`}
              onChange={(event) => {
                setTime(event.target.value);
                setQuestion(null);
              }}
              type="time"
              value={time}
            />
            <FieldDescription id={`${id}-time-hint`}>
              Grenada time{sentAtTyped ? `. That is ${full(sentAtTyped)}` : ""}
            </FieldDescription>
          </Field>
        </div>
        <History entries={entries} />
        {error ? <FieldError>{error}</FieldError> : null}
        <p aria-live="polite" className="text-sm empty:hidden">
          {saved ? "Recorded." : ""}
        </p>
        {question ? (
          <div className="space-y-2" role="alert">
            <p className="text-sm font-medium">{question.text}</p>
            <div className="flex flex-wrap gap-2">
              <Button
                className={TOUCH}
                onClick={() => record(question.sentAt, true)}
                type="button"
              >
                Yes, record it
              </Button>
              <Button
                className={TOUCH}
                onClick={() => setQuestion(null)}
                type="button"
                variant="outline"
              >
                No, change the time
              </Button>
            </div>
          </div>
        ) : null}
        <div className={cn("flex flex-wrap gap-2", question && "hidden")}>
          <Button className={TOUCH} disabled={pending} type="submit">
            {newest ? "Correct the time" : "Record as sent"}
          </Button>
          {newest ? null : (
            <Button
              className={TOUCH}
              disabled={pending}
              onClick={() => record(new Date())}
              type="button"
              variant="outline"
            >
              Sent just now
            </Button>
          )}
          {newest?.sent_at ? (
            <Button
              className={TOUCH}
              disabled={pending}
              onClick={() => record(null)}
              type="button"
              variant="outline"
            >
              Not sent after all
            </Button>
          ) : null}
        </div>
      </form>
    </details>
  );
}
