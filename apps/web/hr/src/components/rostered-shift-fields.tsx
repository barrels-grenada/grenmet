"use client";

import { Input } from "@barrelsgd/ui/components/ui/input";
import { useState } from "react";
import type { ShiftsByDay } from "@/lib/my-shifts";

function hintFor(
  day: string,
  code: string,
  shifts: ShiftsByDay | null
): string | null {
  if (shifts === null) {
    return "We could not read the roster just now. Type your shift.";
  }
  if (!day) {
    return null;
  }
  const rostered = shifts[day];
  if (!rostered) {
    return "The published roster has no single shift for you on this day.";
  }
  return code === rostered
    ? "From the published roster. Change it if it is wrong."
    : `The published roster says ${rostered}.`;
}

/**
 * A day and the person's own shift on it. The shift comes from the published
 * roster and follows the day until the person types one. With scripts off the
 * starting day keeps its shift and both fields are plain inputs.
 */
export function RosteredShiftFields({
  dayLabel,
  dayName,
  id,
  initialDay = "",
  maxLength,
  required = false,
  shiftLabel,
  shiftName,
  shifts,
}: {
  dayLabel: string;
  dayName: string;
  id: string;
  initialDay?: string;
  maxLength: number;
  /** Whether the shift must be given; the day always must. */
  required?: boolean;
  shiftLabel: string;
  shiftName: string;
  shifts: ShiftsByDay | null;
}) {
  const [day, setDay] = useState(initialDay);
  const [typed, setTyped] = useState<string | null>(null);
  const code = typed ?? shifts?.[day] ?? "";
  const hint = hintFor(day, code, shifts);
  const hintId = `${id}-shift-hint`;
  return (
    <>
      <label className="grid gap-1" htmlFor={`${id}-day`}>
        {dayLabel}
        <Input
          id={`${id}-day`}
          name={dayName}
          onChange={(event) => setDay(event.target.value)}
          required
          type="date"
          value={day}
        />
      </label>
      <div className="grid content-start gap-1">
        <label className="grid gap-1" htmlFor={`${id}-shift`}>
          {shiftLabel}
          <Input
            aria-describedby={hint ? hintId : undefined}
            id={`${id}-shift`}
            maxLength={maxLength}
            name={shiftName}
            onChange={(event) => setTyped(event.target.value)}
            required={required}
            value={code}
          />
        </label>
        {hint ? (
          <p className="text-muted-foreground text-sm" id={hintId}>
            {hint}
          </p>
        ) : null}
      </div>
    </>
  );
}
