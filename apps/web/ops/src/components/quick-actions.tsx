"use client";

import { checkSignIn } from "@barrelsgd/admin-kit/lib/session-lock";
import type { FormEvent } from "react";
import { useRef, useState } from "react";
import { COMPACT_FIELD } from "@/components/controls";
import { KeptWordsNotice, useKeptWords } from "@/components/use-kept-words";
import { WriterField } from "@/components/writer";
import { readFormAnswer } from "@/lib/kept-words";

interface Choice {
  id: string;
  name: string;
}

interface QuickActionsProps {
  categories: readonly Choice[];
  /** A no-script outcome from the address, shown until the next submit. */
  initialNotice?: { good: boolean; text: string } | null;
  logs: readonly Choice[];
  /** Called after a write went through, so the Now view can re-read at once. */
  onDone?: () => void;
  /** The organisation's address segment. */
  org: string;
}

type Status = { good: boolean; text: string } | null;

const FIELD = `${COMPACT_FIELD} w-full`;
const BUTTON =
  "bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium disabled:opacity-60 max-lg:min-h-11";

/**
 * Two small forms on the Now view: add an ops log entry, report an incident.
 * Each is a real HTML form that posts to its route, so it still works before
 * hydration and with scripts off (the route redirects back with a fixed code);
 * with scripts it submits in place and the picture re-reads straight away.
 */
export function QuickActions({
  categories,
  initialNotice = null,
  logs,
  onDone,
  org,
}: QuickActionsProps) {
  const [status, setStatus] = useState<Status>(initialNotice);
  const [busy, setBusy] = useState(false);
  const base = `/api/org/${encodeURIComponent(org)}`;

  const logForm = useRef<HTMLFormElement>(null);
  const incidentForm = useRef<HTMLFormElement>(null);
  const log = useKeptWords(logForm, `${base}/log-entry`, true, () => undefined);
  const incident = useKeptWords(
    incidentForm,
    `${base}/incident`,
    true,
    () => undefined
  );

  function saved(
    form: HTMLFormElement,
    data: FormData,
    draft: typeof log,
    result: NonNullable<Status>
  ) {
    const same =
      JSON.stringify([...data]) === JSON.stringify([...new FormData(form)]);
    if (same) {
      form.reset();
    } else {
      setStatus({
        ...result,
        text: `${result.text} What you typed afterward is still here.`,
      });
    }
    draft.savedInPlace(same);
    onDone?.();
  }

  async function submit(
    event: FormEvent<HTMLFormElement>,
    path: string,
    draft: typeof log,
    success: string
  ) {
    event.preventDefault();
    if (!draft.allowsSubmit()) return;
    const form = event.currentTarget;
    const data = new FormData(form);
    setBusy(true);
    setStatus(null);
    const settle = draft.begin();
    try {
      const response = await fetch(`${base}/${path}`, {
        body: JSON.stringify(Object.fromEntries(data)),
        headers: { "content-type": "application/json" },
        method: "POST",
      });
      const result = await readFormAnswer(response, settle);
      if (!form.isConnected) return;
      if (response.status === 401) {
        // The page's own watch covers it, and what was typed stays.
        if (!checkSignIn()) window.location.assign("/signin");
        setStatus({ good: false, text: "Not saved yet. Send it again." });
        return;
      }
      const good = response.status === 201;
      const outcome = {
        good,
        text: good ? success : (result.message ?? "That did not go through."),
      };
      setStatus(outcome);
      if (good || result.kind === "partial") saved(form, data, draft, outcome);
    } catch {
      settle();
      setStatus({
        good: false,
        text: "No answer came back. Look for it before sending again.",
      });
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
          autoComplete="off"
          className="bg-card min-w-0 space-y-2 rounded-md border p-4"
          data-keeps-words=""
          method="post"
          noValidate={log.needsChoice}
          onInput={log.keep}
          onSubmit={(e) => submit(e, "log-entry", log, "Entry added.")}
          ref={logForm}
        >
          <WriterField />
          <h2 className="font-semibold">Add a log entry</h2>
          <KeptWordsNotice draft={log} />
          {logs.length > 1 ? (
            <label className="block text-sm">
              Log
              <select className={FIELD} data-draft-start="" name="logId">
                {logs.map((l) => (
                  <option key={l.id} value={l.id}>
                    {l.name}
                  </option>
                ))}
              </select>
            </label>
          ) : null}
          {logs.length === 1 && logs[0] ? (
            <input
              aria-label="Log"
              data-draft-start={logs[0].name}
              name="logId"
              type="hidden"
              value={logs[0].id}
            />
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
          <button className={BUTTON} disabled={busy} type="submit">
            Add entry
          </button>
        </form>
        <form
          action={`${base}/incident`}
          autoComplete="off"
          className="bg-card min-w-0 space-y-2 rounded-md border p-4"
          data-keeps-words=""
          method="post"
          noValidate={incident.needsChoice}
          onInput={incident.keep}
          onSubmit={(e) => submit(e, "incident", incident, "Incident opened.")}
          ref={incidentForm}
        >
          <WriterField />
          <h2 className="font-semibold">Open an incident</h2>
          <KeptWordsNotice draft={incident} />
          <label className="block text-sm">
            Title
            <input className={FIELD} maxLength={200} name="title" required />
          </label>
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
          <label className="flex items-center gap-2 text-sm max-lg:min-h-11">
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
