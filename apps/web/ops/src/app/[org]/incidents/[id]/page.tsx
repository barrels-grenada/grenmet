import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { Shell } from "@/components/shell";
import { loadIncident } from "@/lib/actions";
import { FLASH_COOKIE, noticeFromFlash } from "@/lib/notice";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Incident" };

const FIELD = "bg-background w-full rounded-md border px-2 py-1.5 text-sm";
const BUTTON =
  "bg-primary text-primary-foreground rounded-md px-3 py-1.5 text-sm font-medium";

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function checkState(c: { done_at: string | null; required: boolean }) {
  if (c.done_at) return "Done";
  return c.required ? "To do (required)" : "To do";
}

export default async function IncidentPage({
  params,
}: {
  params: Promise<{ org: string; id: string }>;
}) {
  const { org, id } = await params;
  const here = `/${org}/incidents/${id}`;
  const flash = (await cookies()).get(FLASH_COOKIE)?.value;
  const session = await requireSession(here);
  const result = await loadIncident(session.accessToken, org, id);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;
  const api = `/api/org/${encodeURIComponent(org)}/incidents/${encodeURIComponent(id)}`;
  const notice = noticeFromFlash(flash);

  if (result.kind !== "ok") {
    return (
      <Shell
        email={session.email}
        name={session.name}
        org={org}
        title="Incident"
      >
        <p role="alert">
          {result.kind === "no-access"
            ? "Incidents are not switched on for this organisation, or your role does not include them."
            : "The incident could not be loaded. Try again in a moment."}
        </p>
      </Shell>
    );
  }
  const { incident } = result;
  const writable = incident.status === "open";

  return (
    <Shell
      email={session.email}
      name={session.name}
      org={org}
      title={`${result.organisationName}, ${incident.reference}`}
    >
      <a
        className="hover:bg-muted inline-block rounded-md border px-3 py-1.5 text-sm"
        href={`${base}/incidents`}
      >
        All incidents
      </a>
      {notice ? (
        <p
          className={`rounded-md border px-4 py-2 text-sm ${
            notice.good ? "border-primary" : "border-destructive"
          }`}
          role={notice.good ? "status" : "alert"}
        >
          {notice.text}
        </p>
      ) : null}
      <section
        aria-label="Incident"
        className="bg-card space-y-1 rounded-md border p-4"
      >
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

      {incident.checks.length > 0 ? (
        <section
          aria-label="Checklist"
          className="bg-card rounded-md border p-4"
        >
          <h2 className="mb-2 font-semibold">Checklist</h2>
          <ul className="space-y-1 text-sm">
            {incident.checks.map((c) => (
              <li key={c.id}>
                {checkState(c)}: {c.label}
              </li>
            ))}
          </ul>
        </section>
      ) : null}

      <section aria-label="Timeline" className="bg-card rounded-md border p-4">
        <h2 className="mb-2 font-semibold">Timeline</h2>
        {incident.timeline.length === 0 ? (
          <p className="text-muted-foreground text-sm">Nothing recorded yet.</p>
        ) : (
          <ol className="space-y-1 text-sm">
            {incident.timeline.map((t) => (
              <li className="flex gap-3" key={t.id}>
                <span className="text-muted-foreground tabular-nums">
                  {when(t.occurred_at)}
                </span>
                <span>
                  {t.text}
                  {t.author_name ? ` (${t.author_name})` : ""}
                </span>
              </li>
            ))}
          </ol>
        )}
      </section>

      {writable ? (
        <div className="grid gap-4 md:grid-cols-2">
          <form
            action={`${api}/action`}
            className="bg-card space-y-2 rounded-md border p-4"
            method="post"
          >
            <h2 className="font-semibold">Record an action</h2>
            <label className="block text-sm">
              What was done
              <textarea
                className={FIELD}
                maxLength={5000}
                name="text"
                required
                rows={3}
              />
            </label>
            <button className={BUTTON} type="submit">
              Record action
            </button>
          </form>
          <form
            action={`${api}/close`}
            className="bg-card space-y-2 rounded-md border p-4"
            method="post"
          >
            <h2 className="font-semibold">Close the incident</h2>
            <p className="text-muted-foreground text-sm">
              Closing locks the incident. It is refused while a required
              checklist item is not done.
            </p>
            <button className={BUTTON} type="submit">
              Close incident
            </button>
          </form>
        </div>
      ) : (
        <p className="text-muted-foreground text-sm">
          This incident is {incident.status}, so actions cannot be added here.
        </p>
      )}
    </Shell>
  );
}
