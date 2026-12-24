import type {
  IncidentCheckPublic,
  IncidentNotePublic,
} from "@barrelsgd/api-client";
import { Textarea } from "@barrelsgd/ui/components/ui/textarea";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import { IncidentSafety } from "@/components/safety/incident-issues";
import { Shell } from "@/components/shell";
import { loadIncident } from "@/lib/actions";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import { hasSafety, loadIssuesOfIncident } from "@/lib/safety/load";
import { requireSession } from "@/lib/session";
import { IncidentForms, IncidentSubmit } from "./incident-forms";
import { IncidentWeather } from "./incident-weather";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Incident" };

const CARD = "bg-card min-w-0 space-y-2 rounded-md border p-4 wrap-anywhere";
const FIELD = "bg-background max-h-64 rounded-md";

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function checkState(c: IncidentCheckPublic) {
  if (c.done_at) return "Done";
  return c.required ? "To do (required)" : "To do";
}

function Checklist({
  checks,
  action,
}: {
  checks: IncidentCheckPublic[];
  action?: string;
}) {
  return (
    <section aria-label="Checklist" className={CARD}>
      <h2 className="font-semibold">Checklist</h2>
      {checks.length === 0 ? (
        <p className="text-muted-foreground text-sm">No checklist items.</p>
      ) : (
        <ul className="divide-y text-sm">
          {checks.map((check) => (
            <li
              className="flex flex-wrap items-center justify-between gap-2 py-1"
              key={check.id}
            >
              <span className="min-w-0 flex-1 basis-48">
                <strong>{checkState(check)}</strong> {check.label}
                {check.done_at ? (
                  <time
                    className="text-muted-foreground block tabular-nums"
                    dateTime={check.done_at}
                  >
                    {when(check.done_at)}
                  </time>
                ) : null}
              </span>
              {action ? (
                <form action={action} method="post">
                  <input name="check_id" type="hidden" value={check.id} />
                  <input
                    name="done"
                    type="hidden"
                    value={String(!check.done_at)}
                  />
                  <IncidentSubmit outline>
                    {check.done_at ? "Undo" : "Mark done"}{" "}
                    <span className="sr-only">{check.label}</span>
                  </IncidentSubmit>
                </form>
              ) : null}
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}

function Notes({ notes }: { notes: IncidentNotePublic[] }) {
  return (
    <section aria-label="Notes" className={CARD}>
      <h2 className="font-semibold">Notes</h2>
      {notes.length === 0 ? (
        <p className="text-muted-foreground text-sm">No notes to show.</p>
      ) : (
        <ol className="divide-y text-sm">
          {notes.map((note) => (
            <li className="space-y-1 py-2" key={note.id}>
              <p className="text-muted-foreground tabular-nums">
                {note.private ? <strong>Private</strong> : null}{" "}
                {when(note.created_at)}
                {note.author_name ? ` · ${note.author_name}` : ""}
              </p>
              <p className="whitespace-pre-wrap">{note.text}</p>
            </li>
          ))}
        </ol>
      )}
    </section>
  );
}

function OpenForms({ api }: { api: string }) {
  return (
    <div className="grid gap-4 md:grid-cols-2">
      <form action={`${api}/action`} className={CARD} method="post">
        <h2 className="font-semibold">Record an action</h2>
        <label className="block text-sm">
          What was done
          <Textarea
            className={FIELD}
            maxLength={2000}
            name="text"
            required
            rows={3}
          />
        </label>
        <IncidentSubmit>Record action</IncidentSubmit>
      </form>
      <form action={`${api}/note`} className={CARD} method="post">
        <h2 className="font-semibold">Add a note</h2>
        {/* Post privacy first so a truncated body cannot lose it after the text. */}
        <label className="flex min-h-11 items-center gap-2 text-sm">
          <input
            aria-describedby="private-note-warning"
            className="size-5 shrink-0"
            name="private"
            type="checkbox"
            value="true"
          />
          Private note (only visible to roles with private access)
        </label>
        <p className="text-muted-foreground text-sm" id="private-note-warning">
          If your role lacks access to private notes, the note is refused and
          the text is not kept.
        </p>
        <label className="block text-sm">
          Note
          <Textarea
            className={FIELD}
            maxLength={5000}
            name="text"
            required
            rows={3}
          />
        </label>
        <IncidentSubmit>Add note</IncidentSubmit>
      </form>
      <form
        action={`${api}/close`}
        className="bg-card flex flex-wrap items-center justify-between gap-3 rounded-md border p-4 md:col-span-2"
        method="post"
      >
        <div>
          <h2 className="font-semibold">Close the incident</h2>
          <p className="text-muted-foreground text-sm">
            Closing locks the incident. Complete all required checklist items
            first.
          </p>
        </div>
        <IncidentSubmit outline>Close incident</IncidentSubmit>
      </form>
    </div>
  );
}

export default async function IncidentPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const here = `/${org}/incidents/${id}`;
  const flash = flashOn(await cookies(), here);
  const session = await requireSession(here);
  const safetyMenu = hasSafety(session.accessToken, org);
  const result = await loadIncident(session.accessToken, org, id);
  const safety = await safetyMenu;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const api = `/api/org/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`;
  // A failed read shows no list, so the notice must not point at one.
  const loaded = result.kind === "ok";
  const checkList = loaded
    ? "Check the list below before you try again."
    : "Check the incident when it loads, before you try again.";
  const notice = noticeFromFlash(flash, {
    action: {
      conflict: "This incident is locked. The action was not recorded.",
      failed: `We could not confirm whether the action was recorded. ${checkList}`,
    },
    check: {
      conflict: "Only an open incident can have its checklist changed.",
      failed: loaded
        ? "We could not confirm the change. Check the list below."
        : `We could not confirm the change. ${checkList}`,
    },
    note: {
      invalid: "Enter a note of up to 5,000 characters.",
      forbidden: "Your role does not allow this note. It was not added.",
      conflict: "This incident is locked. The note was not added.",
      failed: `We could not confirm whether the note was added. ${checkList}`,
    },
    reopen: {
      invalid: "Enter a reason for reopening in 1,000 characters or fewer.",
      conflict: "Only a closed incident can be reopened.",
      failed: loaded
        ? "We could not confirm whether the incident was reopened. Check the timeline below."
        : `We could not confirm whether the incident was reopened. ${checkList}`,
    },
    weather: {
      invalid:
        "Choose the airport. A typed report also needs its text and the time it was observed, which can't be in the future or more than a year ago. A report you typed was not kept.",
      "not-found":
        "We could not find a weather report of that airport from 90 minutes before to 30 minutes after the incident. There may be none, or the observations can't be read now. You can type one in.",
      conflict:
        "The weather was not changed: the incident is locked, or its time was changed just now. A report you typed was not kept.",
      failed:
        "We could not confirm whether the weather report was saved. Look at the weather on this incident before you try again. If it is not there, a report you typed was not kept.",
    },
  });

  if (result.kind !== "ok") {
    return (
      <Shell
        email={session.email}
        name={session.name}
        org={org}
        safety={safety}
        title="Incident"
      >
        <FlashNotice notice={notice} />
        <p role="alert">
          {result.kind === "no-access"
            ? "Incidents are not switched on for this organisation, or your role does not include them."
            : "The incident could not be loaded. Try again in a moment."}
        </p>
      </Shell>
    );
  }
  const { incident } = result;
  const issues = safety
    ? await loadIssuesOfIncident(session.accessToken, org, incident.id)
    : null;
  const writable = incident.status === "open";

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      safety={safety}
      title={`${result.organisationName}, ${incident.reference}`}
    >
      <a
        className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
        href={`${base}/incidents`}
      >
        All incidents
      </a>{" "}
      <a
        className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
        href={`${base}/actions?kind=incidents.incident&id=${encodeURIComponent(id)}#new`}
      >
        Write an action
      </a>
      <FlashNotice notice={notice} />
      <section aria-label="Incident" className={CARD}>
        <h1 className="text-xl font-semibold">{incident.title}</h1>
        <p className="text-muted-foreground text-sm">
          {incident.reference}, {incident.status}
          {incident.exercise ? ", exercise" : ""}
          {incident.location ? `, ${incident.location}` : ""}, occurred{" "}
          {when(incident.occurred_at)}
          {incident.reported_by_name
            ? `, reported by ${incident.reported_by_name}`
            : ""}
        </p>
        {incident.summary ? <p>{incident.summary}</p> : null}
      </section>
      <IncidentForms>
        <Checklist
          action={writable ? `${api}/check` : undefined}
          checks={incident.checks}
        />
        <IncidentWeather
          action={writable ? `${api}/weather` : undefined}
          incident={incident}
        />
        {writable ? <OpenForms api={api} /> : null}
        {incident.status === "closed" ? (
          <form action={`${api}/reopen`} className={CARD} method="post">
            <h2 className="font-semibold">Reopen the incident</h2>
            <p className="text-muted-foreground text-sm">
              This incident is locked. Reopening records your reason on the
              timeline and in the ops log.
            </p>
            <label className="block text-sm">
              Reason for reopening
              <Textarea
                className={FIELD}
                maxLength={1000}
                name="reason"
                required
                rows={3}
              />
            </label>
            <IncidentSubmit>Reopen incident</IncidentSubmit>
          </form>
        ) : null}
      </IncidentForms>
      {incident.status === "draft" ? (
        <p className="text-muted-foreground text-sm">
          This incident is a draft and is read only here.
        </p>
      ) : null}
      <section aria-label="Timeline" className={CARD}>
        <h2 className="mb-2 font-semibold">Timeline</h2>
        {incident.timeline.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing recorded yet.</p>
        ) : (
          <ol className="space-y-1 text-sm">
            {incident.timeline.map((t) => (
              <li className="flex flex-col sm:flex-row sm:gap-3" key={t.id}>
                <span className="text-muted-foreground shrink-0 tabular-nums">
                  {when(t.occurred_at)}
                </span>
                <span className="min-w-0 whitespace-pre-wrap">
                  {t.text}
                  {t.author_name ? ` (${t.author_name})` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>
      <Notes notes={incident.notes} />
      {issues ? (
        <IncidentSafety incidentId={incident.id} org={org} result={issues} />
      ) : null}
    </Shell>
  );
}
