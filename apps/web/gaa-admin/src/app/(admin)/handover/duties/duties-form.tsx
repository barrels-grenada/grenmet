"use client";

import type { ShiftDuty } from "@barrelsgd/api-client";
import { productTitle } from "@barrelsgd/gms/products";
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
import { useId, useRef, useState, useTransition } from "react";
import { useLeaveQuestion } from "@/lib/leave-question";
import { useNamedAction } from "@/lib/page-account-client";
import { SHIFTS, USUAL_SETTING } from "@/lib/shift/duties";
import type { ShiftHours } from "@/lib/shift/shift-status";
import { inShift } from "@/lib/shift/shift-status";
import { saveDuties } from "./actions";

const KINDS = [
  "morning",
  "midday",
  "evening",
  "marine-forecast",
  "outlook",
] as const satisfies readonly ShiftDuty["kind"][];
const YEAR_DAY = /^\d{2}-\d{2}$/u;
/** High enough for a finger. */
const TOUCH = "h-11";
const TOUCH_SELECT = "[&_select]:h-11";

const shiftTitle = (key: ShiftDuty["shift"]) =>
  SHIFTS.find((shift) => shift.key === key)?.title ?? key;

/** "06-01" as "1 June". */
function yearDay(day: string): string {
  return new Date(`2000-${day}T00:00:00Z`).toLocaleDateString("en-GB", {
    day: "numeric",
    month: "long",
    timeZone: "UTC",
  });
}

const when = (duty: ShiftDuty) =>
  duty.season_from && duty.season_to
    ? `${yearDay(duty.season_from)} to ${yearDay(duty.season_to)}`
    : "All year";

/** What the shifts owe, for those who may only read it. */
export function DutiesTable({ duties }: { duties: readonly ShiftDuty[] }) {
  if (duties.length === 0) {
    return <p className="text-sm">No shift owes a forecast.</p>;
  }
  return (
    <ul className="divide-y">
      {SHIFTS.flatMap((shift) =>
        duties
          .filter((duty) => duty.shift === shift.key)
          .map((duty) => (
            <li
              className="flex flex-wrap gap-x-4 gap-y-1 py-2 text-sm"
              key={`${duty.kind}-${duty.time}`}
            >
              <span className="w-12 font-mono tabular-nums">{duty.time}</span>
              <span className="flex-1">{productTitle(duty.kind)}</span>
              <span className="text-muted-foreground">
                {shift.title}, {when(duty)}, late after{" "}
                {duty.grace_minutes ?? 0} min
              </span>
            </li>
          ))
      )}
    </ul>
  );
}

interface Row extends ShiftDuty {
  /** Of this page only: a row keeps its fields when another is removed. */
  id: number;
}

const DAY = 24 * 60;
const minutes = (time: string) =>
  Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5));

/** Minutes between two times of day, also over midnight. */
function apart(one: string, other: string): number {
  const gap = Math.abs(minutes(one) - minutes(other));
  return Math.min(gap, DAY - gap);
}

/** Whether the calendar has this day in a leap year. An unfinished one is the browser's to refuse. */
function exists(day: string | null | undefined): boolean {
  if (!(day && YEAR_DAY.test(day))) return true;
  const at = new Date(`2000-${day}T00:00:00Z`);
  return !Number.isNaN(at.getTime()) && at.toISOString().slice(5, 10) === day;
}

interface Problems {
  kind?: string;
  seasonFrom?: string;
  seasonTo?: string;
  time?: string;
}

/** What the server would refuse in this row, said where it stands. */
function problemsOf(
  row: Row,
  rows: readonly Row[],
  hours: Record<ShiftDuty["shift"], ShiftHours> | null
): Problems {
  const same = rows.filter((one) => one.id !== row.id && one.kind === row.kind);
  const found: Problems = {};
  if (row.kind !== "outlook" && same.length > 0) {
    found.kind = `${productTitle(row.kind)} stands in the list more than once. Only outlooks may repeat.`;
  }
  if (row.time !== "") {
    const worked = hours?.[row.shift];
    const near =
      row.kind === "outlook"
        ? same.find(
            (one) => one.time !== "" && apart(one.time, row.time) < 6 * 60
          )
        : undefined;
    if (worked && !inShift(row.time, worked)) {
      found.time = `The ${shiftTitle(row.shift).toLowerCase()} works from ${worked.start} to ${worked.end}.`;
    } else if (near) {
      found.time = `Another outlook is due at ${near.time}. Outlooks are at least six hours apart.`;
    }
  }
  const NO_DAY = "This day does not exist. Write the month, then the day.";
  if (!exists(row.season_from)) found.seasonFrom = NO_DAY;
  if (!exists(row.season_to)) found.seasonTo = NO_DAY;
  return found;
}

function DutyFields({
  onChange,
  onRemove,
  problems,
  row,
}: {
  onChange: (change: Partial<ShiftDuty>) => void;
  onRemove: () => void;
  problems: Problems;
  row: Row;
}) {
  const id = useId();
  const name = `${productTitle(row.kind)} at ${row.time || "no time"}`;
  return (
    <fieldset className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <legend className="sr-only">{name}</legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field>
          <FieldLabel htmlFor={`${id}-kind`}>Forecast</FieldLabel>
          <NativeSelect
            aria-describedby={problems.kind ? `${id}-kind-error` : undefined}
            aria-invalid={Boolean(problems.kind)}
            className={TOUCH_SELECT}
            id={`${id}-kind`}
            onChange={(event) =>
              onChange({ kind: event.target.value as ShiftDuty["kind"] })
            }
            value={row.kind}
          >
            {KINDS.map((kind) => (
              <NativeSelectOption key={kind} value={kind}>
                {productTitle(kind)}
              </NativeSelectOption>
            ))}
          </NativeSelect>
          {problems.kind ? (
            <FieldError id={`${id}-kind-error`}>{problems.kind}</FieldError>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-shift`}>Shift</FieldLabel>
          <NativeSelect
            className={TOUCH_SELECT}
            id={`${id}-shift`}
            onChange={(event) =>
              onChange({ shift: event.target.value as ShiftDuty["shift"] })
            }
            value={row.shift}
          >
            {SHIFTS.map(({ key, title }) => (
              <NativeSelectOption key={key} value={key}>
                {title}
              </NativeSelectOption>
            ))}
          </NativeSelect>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-time`}>Due at</FieldLabel>
          <Input
            aria-describedby={problems.time ? `${id}-time-error` : undefined}
            aria-invalid={Boolean(problems.time)}
            className={TOUCH}
            id={`${id}-time`}
            onChange={(event) => onChange({ time: event.target.value })}
            required
            type="time"
            value={row.time}
          />
          {problems.time ? (
            <FieldError id={`${id}-time-error`}>{problems.time}</FieldError>
          ) : null}
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-grace`}>Late after (minutes)</FieldLabel>
          <Input
            className={TOUCH}
            id={`${id}-grace`}
            max={180}
            min={0}
            onChange={(event) =>
              onChange({
                // Left empty it stays empty, and the browser asks for it.
                grace_minutes: Number.isNaN(event.target.valueAsNumber)
                  ? undefined
                  : event.target.valueAsNumber,
              })
            }
            required
            type="number"
            value={row.grace_minutes ?? ""}
          />
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-from`}>Season from (optional)</FieldLabel>
          <Input
            aria-describedby={`${id}-season${problems.seasonFrom ? ` ${id}-from-error` : ""}`}
            aria-invalid={Boolean(problems.seasonFrom)}
            className={TOUCH}
            id={`${id}-from`}
            onChange={(event) =>
              onChange({ season_from: event.target.value || null })
            }
            pattern="(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])"
            placeholder="06-01"
            required={Boolean(row.season_to)}
            value={row.season_from ?? ""}
          />
          {problems.seasonFrom ? (
            <FieldError id={`${id}-from-error`}>
              {problems.seasonFrom}
            </FieldError>
          ) : null}
          <FieldDescription id={`${id}-season`}>
            Month and day. Empty: all year
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-to`}>Season to (optional)</FieldLabel>
          <Input
            aria-describedby={`${id}-season${problems.seasonTo ? ` ${id}-to-error` : ""}`}
            aria-invalid={Boolean(problems.seasonTo)}
            className={TOUCH}
            id={`${id}-to`}
            onChange={(event) =>
              onChange({ season_to: event.target.value || null })
            }
            pattern="(0[1-9]|1[0-2])-(0[1-9]|[12][0-9]|3[01])"
            placeholder="11-30"
            required={Boolean(row.season_from)}
            value={row.season_to ?? ""}
          />
          {problems.seasonTo ? (
            <FieldError id={`${id}-to-error`}>{problems.seasonTo}</FieldError>
          ) : null}
        </Field>
      </div>
      <Button
        aria-label={`Remove ${name}`}
        className={TOUCH}
        onClick={onRemove}
        type="button"
        variant="outline"
      >
        Remove
      </Button>
    </fieldset>
  );
}

/** For an administrator: change what the shifts owe. Nothing counts until it is saved. */
export function DutiesForm({
  hours,
  saved: opened,
}: {
  /** From the roster; null when it did not give them all. */
  hours: Record<ShiftDuty["shift"], ShiftHours> | null;
  /** What was saved when the page was read; null: the usual ones. */
  saved: ShiftDuty[] | null;
}) {
  const [before, setBefore] = useState(opened);
  const [rows, setRows] = useState<Row[]>(() =>
    (opened ?? USUAL_SETTING).map((duty, id) => ({ ...duty, id }))
  );
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [asking, setAsking] = useState(false);
  const [pending, start] = useTransition();
  const named = useNamedAction();
  const add = useRef<HTMLButtonElement>(null);

  useLeaveQuestion(changed);

  const problems = new Map(
    rows.map((row) => [row.id, problemsOf(row, rows, hours)])
  );

  function edit(next: Row[]) {
    setRows(next);
    setChanged(true);
    setError(null);
    setSaved(false);
    setAsking(false);
  }

  function save(next: ShiftDuty[] | null) {
    setError(null);
    setSaved(false);
    setAsking(false);
    start(async () => {
      const outcome = await named((account) =>
        saveDuties(account, next, before)
      ).catch(() => ({
        error:
          "The connection dropped. Reload the page and look before you try again.",
      }));
      if ("error" in outcome) {
        setError(outcome.error);
        return;
      }
      setBefore(next);
      // The list keeps its place, so that "Saved." stays to be read.
      if (next === null) {
        setRows(USUAL_SETTING.map((duty, id) => ({ ...duty, id })));
      }
      setChanged(false);
      setSaved(true);
    });
  }

  return (
    <form
      className="space-y-4"
      data-unsent={changed ? "" : undefined}
      onSubmit={(event) => {
        event.preventDefault();
        if ([...problems.values()].some((of) => Object.keys(of).length > 0)) {
          setError("Not saved. Look at what is marked in red above.");
          event.currentTarget
            .querySelector<HTMLElement>('[aria-invalid="true"]')
            ?.focus();
          return;
        }
        save(rows.map(({ id: _, ...duty }) => duty));
      }}
    >
      {hours ? null : (
        <p className="text-muted-foreground text-sm">
          The roster did not give the hours of every shift, so nothing checks
          that a time falls in its shift.
        </p>
      )}
      {/* An edit made while it saves would not be in what is saved. */}
      <fieldset className="space-y-4" disabled={pending}>
        <legend className="sr-only">Forecasts</legend>
        {rows.length === 0 ? (
          <p className="text-sm">No shift owes a forecast.</p>
        ) : null}
        {rows.map((row) => (
          <DutyFields
            key={row.id}
            onChange={(change) =>
              edit(
                rows.map((one) =>
                  one.id === row.id ? { ...one, ...change } : one
                )
              )
            }
            onRemove={() => {
              edit(rows.filter((one) => one.id !== row.id));
              add.current?.focus();
            }}
            problems={problems.get(row.id) ?? {}}
            row={row}
          />
        ))}
      </fieldset>
      {error ? <FieldError>{error}</FieldError> : null}
      <p aria-live="polite" className="text-sm">
        {saved ? "Saved." : ""}
      </p>
      {asking ? (
        <div className="space-y-2" role="alert">
          <p className="text-sm font-medium">
            The usual list takes the place of the saved one for everybody, at
            once.{changed ? " Your changes here are lost too." : ""} Go back to
            it?
          </p>
          <div className="flex flex-wrap gap-2">
            <Button className={TOUCH} onClick={() => save(null)} type="button">
              Yes, use the usual list
            </Button>
            <Button
              className={TOUCH}
              onClick={() => setAsking(false)}
              type="button"
              variant="outline"
            >
              No, keep this list
            </Button>
          </div>
        </div>
      ) : null}
      <div className={cn("flex flex-wrap gap-2", asking && "hidden")}>
        <Button
          className={TOUCH}
          disabled={pending}
          onClick={() =>
            edit([
              ...rows,
              {
                grace_minutes: 15,
                id: Math.max(-1, ...rows.map((row) => row.id)) + 1,
                kind: "outlook",
                season_from: null,
                season_to: null,
                shift: "morning",
                time: "",
              },
            ])
          }
          ref={add}
          type="button"
          variant="outline"
        >
          Add a forecast
        </Button>
        <Button className={TOUCH} disabled={pending || !changed} type="submit">
          Save
        </Button>
        {before === null ? null : (
          <Button
            className={TOUCH}
            disabled={pending}
            onClick={() => setAsking(true)}
            type="button"
            variant="outline"
          >
            Go back to the usual list
          </Button>
        )}
      </div>
    </form>
  );
}
