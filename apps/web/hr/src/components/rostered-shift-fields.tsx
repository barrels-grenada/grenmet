"use client";

import { Input } from "@barrelsgd/ui/components/ui/input";
import { useState, useSyncExternalStore } from "react";
import type { MyShifts } from "@/lib/my-shifts";

function hintFor(
  day: string,
  code: string,
  shifts: MyShifts | null
): string | null {
  if (shifts === null) {
    return "We could not read the roster just now. Type your shift.";
  }
  if (!day) {
    return null;
  }
  if (day < shifts.start || day > shifts.end) {
    return "We did not look this far on the roster. Type your shift.";
  }
  const rostered = shifts.byDay[day];
  if (!rostered) {
    return "The published roster gives no single working shift for you on this day.";
  }
  return code === rostered
    ? "From the published roster. Change it if it is wrong."
    : `The published roster says ${rostered}.`;
}

function subscribeToNothing() {
  return () => {
    /* nothing to stop */
  };
}

/** False in the server's page and with scripts off, true once the page runs. */
function useRunsInBrowser(): boolean {
  return useSyncExternalStore(
    subscribeToNothing,
    () => true,
    () => false
  );
}

/**
 * A day and the person's own shift on it. The shift comes from the published
 * roster and follows the day until the person types one. With scripts off the
 * shift could not follow the day, so it stays empty and both are plain inputs.
 */
export function RosteredShiftFields({
  dayLabel,
  dayName,
  id,
  initialDay = "",
  initialShift,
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
  /** A shift the person already sent, after a refusal. */
  initialShift?: string;
  maxLength: number;
  /** Whether the shift must be given; the day always must. */
  required?: boolean;
  shiftLabel: string;
  shiftName: string;
  shifts: MyShifts | null;
}) {
  const [day, setDay] = useState(initialDay);
  const [typed, setTyped] = useState<string | null>(initialShift ?? null);
  const running = useRunsInBrowser();
  const code = typed ?? (running ? shifts?.byDay[day] : undefined) ?? "";
  const hint = running ? hintFor(day, code, shifts) : null;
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
            aria-describedby={hintId}
            id={`${id}-shift`}
            maxLength={maxLength}
            name={shiftName}
            onChange={(event) => setTyped(event.target.value)}
            required={required}
            value={code}
          />
        </label>
        <p
          aria-live="polite"
          className="text-muted-foreground text-sm"
          id={hintId}
        >
          {hint}
        </p>
      </div>
    </>
  );
}
