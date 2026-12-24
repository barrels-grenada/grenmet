"use client";

import type { FormEvent } from "react";
import { useId, useState } from "react";
import type { AirportChoices } from "@/lib/form-choices";
import { occurredWords } from "@/lib/occurred";

interface Choice {
  id: string;
  name: string;
}

interface QuickActionsProps {
  /** The airports an incident can name; null when no log names one. */
  airports?: AirportChoices | null;
  categories: readonly Choice[];
  /** A no-script outcome from the address, shown until the next submit. */
  initialNotice?: { good: boolean; text: string } | null;
  logs: readonly Choice[];
  /** Called after a write went through, so the Now view can re-read at once. */
  onDone?: () => void;
  /** The organisation's address segment. */
  org: string;
}

/** A typed time is said back: a wrong day would hide the record in another day. */
function recorded(success: string, typed: unknown): string {
  const at = occurredWords(typed);
  return at ? `${success} Recorded as happening on ${at}.` : success;
}

type Status = { good: boolean; text: string } | null;

const FIELD = "bg-background w-full rounded-md border px-2 py-1.5 text-sm";
const BUTTON =
  "bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-60";

/**
 * Not filled in with "now": on a page left open that becomes a wrong time that
 * looks checked. Empty, the API records the moment it is sent.
 */
function WhenField() {
  const hint = useId();
  return (
    <div className="space-y-1">
      <label className="block text-sm">
        When it happened (optional)
        <input
          aria-describedby={hint}
          className={FIELD}
          name="occurred_at"
          type="datetime-local"
        />
      </label>
      <p className="text-muted-foreground text-xs" id={hint}>
        Grenada time. Left empty, the time you send it is recorded.
      </p>
    </div>
  );
}

function AirportField({ known, options }: AirportChoices) {
  const hint = useId();
  return (
    <div className="space-y-1">
      <label className="block text-sm">
        Airport (optional)
        <select
          aria-describedby={known ? hint : undefined}
          className={FIELD}
          defaultValue={known?.code ?? ""}
          name="airport"
        >
          <option value="">Not stated</option>
          {options.map(({ code, name }) => (
            <option key={code} value={code}>
              {name}
            </option>
          ))}
        </select>
      </label>
      {known ? (
        <p className="text-muted-foreground text-xs" id={hint}>
          Filled in from your ops log: {known.from}. Change it if it happened
          elsewhere.
        </p>
      ) : null}
    </div>
  );
}

/**
 * Two small forms on the Now view: add an ops log entry, report an incident.
 * Each is a real HTML form that posts to its route, so it still works before
 * hydration and with scripts off (the route redirects back with a fixed code);
 * with scripts it submits in place and the picture re-reads straight away.
 */
export function QuickActions({
  airports = null,
  categories,
  initialNotice = null,
  logs,
  onDone,
  org,
}: QuickActionsProps) {
  const [status, setStatus] = useState<Status>(initialNotice);
  const [busy, setBusy] = useState(false);
  const base = `/api/org/${encodeURIComponent(org)}`;

  async function submit(
    event: FormEvent<HTMLFormElement>,
    path: string,
    success: string
  ) {
    event.preventDefault();
    const form = event.currentTarget;
    const data = new FormData(form);
    const body: Record<string, string | boolean> = {};
    for (const [key, value] of data.entries()) {
      if (typeof value === "string") body[key] = value;
    }
    setBusy(true);
    setStatus(null);
    try {
      const response = await fetch(`${base}/${path}`, {
        body: JSON.stringify(body),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      if (response.status === 401) {
        window.location.assign("/signin");
        return;
      }
      const result = (await response.json()) as { message?: string };
      const good = response.status === 201;
      setStatus({
        good,
        text: good
          ? recorded(success, body.occurred_at)
          : (result.message ?? "That did not go through."),
      });
      if (good) {
        form.reset();
        onDone?.();
      }
    } catch {
      setStatus({ good: false, text: "That did not go through. Try again." });
    } finally {
      setBusy(false);
    }
  }

  return (
    <section aria-label="Quick actions" className="space-y-3">
      <div aria-live="polite" role="status">
        {status ? (
          <p
            className={`rounded-md border px-4 py-2 text-sm ${
              status.good ? "border-primary" : "border-destructive"
            }`}
            role={status.good ? undefined : "alert"}
          >
            {status.text}
          </p>
        ) : null}
      </div>
      <div className="grid gap-4 md:grid-cols-2">
        <form
          action={`${base}/log-entry`}
          className="bg-card space-y-2 rounded-md border p-4"
          method="post"
          onSubmit={(e) => submit(e, "log-entry", "Entry added.")}
        >
          <h2 className="font-semibold">Add a log entry</h2>
          {logs.length > 1 ? (
            <label className="block text-sm">
              Log
              <select className={FIELD} name="logId">
                {logs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block text-sm">
            What happened
            <textarea
              className={FIELD}
              maxLength={5000}
              name="text"
              required
              rows={3}
            />
          </label>
          <label className="block text-sm">
            Location (optional)
            <input className={FIELD} maxLength={200} name="location" />
          </label>
          <WhenField />
          <button className={BUTTON} disabled={busy} type="submit">
            Add entry
          </button>
        </form>
        <form
          action={`${base}/incident`}
          className="bg-card space-y-2 rounded-md border p-4"
          method="post"
          onSubmit={(e) => submit(e, "incident", "Incident opened.")}
        >
          <h2 className="font-semibold">Open an incident</h2>
          <label className="block text-sm">
            Title
            <input className={FIELD} maxLength={200} name="title" required />
          </label>
          <WhenField />
          {airports ? <AirportField {...airports} /> : null}
          {categories.length > 0 ? (
            <label className="block text-sm">
              Category (optional)
              <select className={FIELD} defaultValue="" name="category_id">
                <option value="">No category</option>
                {categories.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          <label className="block text-sm">
            Summary (optional)
            <textarea
              className={FIELD}
              maxLength={10_000}
              name="summary"
              rows={2}
            />
          </label>
          <label className="block text-sm">
            Location (optional)
            <input className={FIELD} maxLength={200} name="location" />
          </label>
          <label className="flex items-center gap-2 text-sm">
            <input name="exercise" type="checkbox" value="true" />
            This is an exercise
          </label>
          <button className={BUTTON} disabled={busy} type="submit">
            Open incident
          </button>
        </form>
      </div>
    </section>
  );
}
