"use client";

import type { ClockResult } from "@barrelsgd/api-client";
import { useHrClock } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import {
  Field,
  FieldDescription,
  FieldLabel,
} from "@barrelsgd/ui/components/ui/field";
import { Input } from "@barrelsgd/ui/components/ui/input";
import {
  gotNoAnswer,
  lostConnectionMessage,
} from "@barrelsgd/ui/lib/lost-connection";
import { useRef, useState } from "react";
import { SAYS_LOST_ITSELF } from "@/lib/query-client";
import { reportError } from "@/lib/report-error";

interface ClockInProps {
  /** Code from the QR link or NFC tag; empty when typed by hand. */
  initialCode?: string;
}

/** One intended punch: the API counts a repeated key once, for 48 hours. */
interface Press {
  key: string;
  token: string;
}

const PRESS_STORE = "hr-clock-press";

/** The press of this tab that has no answer yet, also after a reload. */
function storedPress(): Press | null {
  try {
    return JSON.parse(sessionStorage.getItem(PRESS_STORE) ?? "null");
  } catch {
    return null;
  }
}

function storePress(press: Press | null) {
  try {
    if (press) sessionStorage.setItem(PRESS_STORE, JSON.stringify(press));
    else sessionStorage.removeItem(PRESS_STORE);
  } catch {
    // Without storage the key lives as long as the page.
  }
}

function timeLabel(value: string | null | undefined): string {
  if (!value) return "";
  return new Date(value).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Grenada",
  });
}

function errorMessage(error: unknown): string {
  const { data, status } = (error ?? {}) as {
    data?: { code?: string };
    status?: number;
  };
  if (gotNoAnswer(error)) {
    return "We could not tell if it arrived. Press again on this page, it will not count twice.";
  }
  if (data?.code === "clocked_elsewhere_recently") {
    return "You clocked at another clock point a moment ago. Wait a minute, then press again.";
  }
  if (status === 409) return "You have no rostered shift to clock in to now.";
  if (status === 403) return "This clock point belongs to another department.";
  if (status === 404)
    return "This clock code is not valid. Ask your supervisor.";
  return (
    lostConnectionMessage(error) ?? "Could not record your clock-in. Try again."
  );
}

function Outcome({ result }: { result: ClockResult }) {
  const arrived = result.action === "ARRIVED";
  const punch = result.punch as ClockResult["punch"] | undefined;
  const status: string | undefined = punch?.status;
  const what = arrived ? "Arrival" : "Departure";
  const headlines: Record<string, string> = {
    PENDING: `${what} sent for approval`,
    APPROVED: `${what} recorded`,
    REJECTED: `${what} rejected`,
  };
  const headline = (status && headlines[status]) || `${what} received`;
  const attendance = result.attendance;
  const when =
    punch?.punched_at ??
    (arrived ? attendance.arrived_at : attendance.departed_at);
  const late = result.late_minutes ?? 0;
  const early = result.early_departure_minutes ?? 0;
  const overtime = result.overtime_minutes ?? 0;
  const notes: string[] = [];
  if (late > 0) notes.push(`${late} min after the shift start`);
  if (early > 0) notes.push(`${early} min before the shift end`);
  if (overtime > 0) notes.push(`${overtime} min after the shift end`);
  return (
    <section
      aria-label="Clock result"
      className="space-y-1 rounded-xl border px-4 py-3 text-sm"
    >
      <p className="font-medium">
        {headline} at {timeLabel(when)}
      </p>
      {result.duplicate ? (
        <p>
          Your earlier press had arrived, so nothing was added. Press again only
          for your next arrival or departure.
        </p>
      ) : null}
      {status === "PENDING" ? (
        <p className="text-muted-foreground">
          Your supervisor needs to approve this before it counts as attendance.
        </p>
      ) : null}
      {status === "REJECTED" && punch?.review_note ? (
        <p className="text-muted-foreground">Reason: {punch?.review_note}</p>
      ) : null}
      <p className="text-muted-foreground">
        {result.site_name} · shift {attendance.shift_code} (
        {timeLabel(attendance.scheduled_start)}–
        {timeLabel(attendance.scheduled_end)})
      </p>
      {notes.length > 0 ? (
        <p className="text-muted-foreground">{notes.join(" · ")}</p>
      ) : null}
      {arrived || status === "REJECTED" ? null : (
        <p className="text-muted-foreground">
          {status === "PENDING"
            ? "Once approved, submit this shift for supervisor review from the Time Sheet page."
            : "Submit this shift for supervisor review from the Time Sheet page."}
        </p>
      )}
    </section>
  );
}

export function ClockIn({ initialCode = "" }: ClockInProps) {
  const [code, setCode] = useState(initialCode);
  const [result, setResult] = useState<ClockResult>();
  const [error, setError] = useState<string>();
  const clockMutation = useHrClock({ mutation: { meta: SAYS_LOST_ITSELF } });
  const pressRef = useRef<Press | null>(null);

  async function submit() {
    setError(undefined);
    const token = code.trim();
    // Only a recorded punch ends a key. A refusal records nothing, and it can also
    // come after a press without an answer (signed out meanwhile, for example).
    let press = pressRef.current ?? storedPress();
    if (press?.token !== token) press = { key: crypto.randomUUID(), token };
    pressRef.current = press;
    storePress(press);
    try {
      setResult(
        await clockMutation.mutateAsync({
          body: { idempotency_key: press.key, token },
        })
      );
      pressRef.current = null;
      storePress(null);
    } catch (caught) {
      reportError(caught, "hr-clock");
      setResult(undefined);
      setError(errorMessage(caught));
    }
  }

  return (
    <form
      className="space-y-4"
      onSubmit={(event) => {
        event.preventDefault();
        // submit() reports and shows its own errors.
        void submit();
      }}
    >
      {initialCode ? null : (
        <Field>
          <FieldLabel htmlFor="clock-code">Clock point code</FieldLabel>
          <Input
            autoComplete="off"
            id="clock-code"
            onChange={(event) => setCode(event.target.value)}
            value={code}
          />
          <FieldDescription>
            Scanning the tag or poster fills this in. Type the code only if
            scanning fails.
          </FieldDescription>
        </Field>
      )}
      <Button
        disabled={code.trim().length < 8 || clockMutation.isPending}
        size="lg"
        type="submit"
      >
        Clock in or out
      </Button>
      {error ? (
        <p className="text-destructive text-sm" role="alert">
          {error}
        </p>
      ) : null}
      {result ? <Outcome result={result} /> : null}
    </form>
  );
}
