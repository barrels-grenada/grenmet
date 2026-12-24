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
import { useId, useRef, useState, useTransition } from "react";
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

function DutyFields({
  hours,
  onChange,
  onRemove,
  row,
}: {
  hours: Record<ShiftDuty["shift"], ShiftHours>;
  onChange: (change: Partial<ShiftDuty>) => void;
  onRemove: () => void;
  row: Row;
}) {
  const id = useId();
  const outside = row.time !== "" && !inShift(row.time, hours[row.shift]);
  const { end, start } = hours[row.shift];
  const name = `${productTitle(row.kind)} at ${row.time || "no time"}`;
  return (
    <fieldset className="space-y-3 border-t pt-4 first:border-t-0 first:pt-0">
      <legend className="sr-only">{name}</legend>
      <div className="grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <Field>
          <FieldLabel htmlFor={`${id}-kind`}>Forecast</FieldLabel>
          <NativeSelect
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
            aria-describedby={outside ? `${id}-outside` : undefined}
            aria-invalid={outside}
            className={TOUCH}
            id={`${id}-time`}
            onChange={(event) => onChange({ time: event.target.value })}
            required
            type="time"
            value={row.time}
          />
          {outside ? (
            <FieldError id={`${id}-outside`}>
              The {shiftTitle(row.shift).toLowerCase()} works from {start} to{" "}
              {end}.
            </FieldError>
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
            aria-describedby={`${id}-season`}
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
          <FieldDescription id={`${id}-season`}>
            Month and day. Empty: all year
          </FieldDescription>
        </Field>
        <Field>
          <FieldLabel htmlFor={`${id}-to`}>Season to (optional)</FieldLabel>
          <Input
            aria-describedby={`${id}-season`}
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
  duties,
  hours,
  hoursKnown,
  usual,
}: {
  duties: readonly ShiftDuty[];
  hours: Record<ShiftDuty["shift"], ShiftHours>;
  /** False: the roster did not give them all, and the usual ones stand in. */
  hoursKnown: boolean;
  /** True while nothing was ever changed. */
  usual: boolean;
}) {
  const [rows, setRows] = useState<Row[]>(() =>
    duties.map((duty, id) => ({ ...duty, id }))
  );
  const [changed, setChanged] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [saved, setSaved] = useState(false);
  const [pending, start] = useTransition();
  const add = useRef<HTMLButtonElement>(null);
  const outside = rows.some(
    (row) => row.time !== "" && !inShift(row.time, hours[row.shift])
  );

  function edit(next: Row[]) {
    setRows(next);
    setChanged(true);
    setError(null);
    setSaved(false);
  }

  function save(next: ShiftDuty[] | null) {
    setError(null);
    start(async () => {
      const outcome = await saveDuties(next).catch(() => ({
        error:
          "The connection dropped. Reload the page and look before you try again.",
      }));
      if ("error" in outcome) {
        setError(outcome.error);
        return;
      }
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
      onSubmit={(event) => {
        event.preventDefault();
        if (outside) {
          setError(
            "A time lies outside its shift. Change the time or the shift."
          );
          return;
        }
        save(rows.map(({ id: _, ...duty }) => duty));
      }}
    >
      {hoursKnown ? null : (
        <p className="text-muted-foreground text-sm">
          The roster did not give the hours of every shift, so the usual hours
          are used to check the times.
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
            hours={hours}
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
            row={row}
          />
        ))}
      </fieldset>
      {error ? <FieldError>{error}</FieldError> : null}
      <p aria-live="polite" className="text-sm">
        {saved ? "Saved." : ""}
      </p>
      <div className="flex flex-wrap gap-2">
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
        {usual ? null : (
          <Button
            className={TOUCH}
            disabled={pending}
            onClick={() => save(null)}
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
