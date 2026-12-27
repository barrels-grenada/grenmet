"use client";

import type { ClockResult } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import { useActionState, useId } from "react";
import type { ClockState } from "@/app/[orgSlug]/me/clock/actions";
import { clockAction } from "@/app/[orgSlug]/me/clock/actions";
import { AccountForm } from "@/components/account-form";

const IDLE: ClockState = { status: "idle", message: "" };

function timeLabel(value: string | null | undefined): string {
  if (!value) {
    return "";
  }
  return new Date(value).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    timeZone: "America/Grenada",
  });
}

const HEADLINES: Record<string, string> = {
  PENDING: "sent for approval",
  APPROVED: "recorded",
  REJECTED: "rejected",
};

function Outcome({ result }: { result: ClockResult }) {
  const arrived = result.action === "ARRIVED";
  const status: string | undefined = result.punch.status;
  const what = arrived ? "Arrival" : "Departure";
  const attendance = result.attendance;
  const when =
    result.punch.punched_at ??
    (arrived ? attendance.arrived_at : attendance.departed_at);
  const notes: string[] = [];
  if ((result.late_minutes ?? 0) > 0) {
    notes.push(`${result.late_minutes} min after the shift start`);
  }
  if ((result.early_departure_minutes ?? 0) > 0) {
    notes.push(`${result.early_departure_minutes} min before the shift end`);
  }
  if ((result.overtime_minutes ?? 0) > 0) {
    notes.push(`${result.overtime_minutes} min after the shift end`);
  }
  return (
    <section
      aria-label="Clock result"
      className="space-y-1 rounded-xl border px-4 py-3 text-sm"
      role="status"
    >
      <p className="font-medium">
        {what} {(status && HEADLINES[status]) || "received"} at{" "}
        {timeLabel(when)}
      </p>
      {result.duplicate ? (
        <p className="font-medium">
          Already recorded: this punch was sent earlier, so nothing new was
          added.
        </p>
      ) : null}
      {status === "PENDING" ? (
        <p className="text-muted-foreground">
          Your supervisor needs to approve this before it counts as attendance.
        </p>
      ) : null}
      {status === "REJECTED" && result.punch.review_note ? (
        <p className="text-muted-foreground">
          Reason: {result.punch.review_note}
        </p>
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
          Submit this shift for supervisor review from the Time Sheet page.
        </p>
      )}
    </section>
  );
}

/**
 * The clock form. A plain form with a Server Action, so it works with scripts
 * off. The idempotency key comes from the server render, so a double submit
 * answers with the first punch instead of toggling arrival into departure.
 */
export function ClockForm({
  idempotencyKey,
  initialCode,
  orgSlug,
}: {
  idempotencyKey: string;
  initialCode: string;
  orgSlug: string;
}) {
  const id = useId();
  const [state, action, pending] = useActionState<ClockState, FormData>(
    clockAction.bind(null, orgSlug),
    IDLE
  );
  return (
    <AccountForm action={action} className="max-w-md space-y-4" state={state}>
      <input
        name="idempotency_key"
        type="hidden"
        value={state.nextKey ?? idempotencyKey}
      />
      {state.keyHeldAt ? (
        <input name="key_held_at" type="hidden" value={state.keyHeldAt} />
      ) : null}
      {initialCode ? (
        <input name="code" type="hidden" value={initialCode} />
      ) : (
        <div className="space-y-1">
          <label className="text-sm font-medium" htmlFor={`${id}-code`}>
            Clock point code
          </label>
          <Input
            autoComplete="off"
            id={`${id}-code`}
            maxLength={200}
            minLength={8}
            name="code"
            required
          />
          <p className="text-muted-foreground text-sm">
            Scanning the tag or poster fills this in. Type the code only if
            scanning fails.
          </p>
        </div>
      )}
      <Button disabled={pending} size="lg" type="submit">
        Clock in or out
      </Button>
      {state.status === "error" ? (
        <p className="text-destructive text-sm" role="alert">
          {state.message}
        </p>
      ) : null}
      {state.status === "done" && state.result ? (
        <Outcome result={state.result} />
      ) : null}
    </AccountForm>
  );
}
