import { randomUUID } from "node:crypto";
import type { IncidentDetail } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import {
  DateField,
  QUIET_LINK,
  RefusedNotice,
  SelectField,
  TextField,
} from "@/components/safety/parts";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { UseValue } from "@/components/safety/use-value";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import { hasRequests } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import type { SourceIncident } from "@/lib/safety/load";
import { loadNewIssue } from "@/lib/safety/load";
import type { Programme } from "@/lib/safety/programmes";
import { localInput, when } from "@/lib/safety/words";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Report a safety issue" };

/** What the incident says. The person decides what the readers of the issue may know. */
function FromIncident({ incident }: { incident: IncidentDetail }) {
  const rows = [
    {
      button: "Use this title",
      field: "new-title",
      name: "Title",
      shown: incident.title,
      value: incident.title,
    },
    {
      button: "Use this place",
      field: "new-location",
      name: "Place",
      shown: incident.location,
      value: incident.location,
    },
    {
      button: "Use this time",
      field: "new-occurred",
      name: "Date and time",
      shown: incident.occurred_at && when(incident.occurred_at),
      value: localInput(incident.occurred_at),
    },
  ];
  return (
    <section
      aria-labelledby="from-incident"
      className="border-border space-y-3 rounded-md border p-4"
    >
      <h2 className="font-semibold" id="from-incident">
        From the incident {incident.reference}
      </h2>
      <p className="text-sm">
        The issue will be linked to this incident. People who read safety issues
        may not be allowed to read incidents, so nothing is copied by itself.
        Use only what they may know.
      </p>
      <dl className="divide-border divide-y text-sm">
        {rows.map(({ button, field, name, shown, value }) =>
          shown && value ? (
            <div
              className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2 py-2"
              key={field}
            >
              <div className="min-w-0 flex-1 basis-48">
                <dt className="text-muted-foreground">{name}</dt>
                <dd className="wrap-anywhere">{shown}</dd>
              </div>
              <dd>
                <UseValue field={field} value={value}>
                  {button}
                </UseValue>
              </dd>
            </div>
          ) : null
        )}
      </dl>
    </section>
  );
}

function ReadersOnly() {
  return (
    <div className="max-w-prose space-y-2">
      <h1 className="text-2xl font-semibold">
        You cannot report a safety issue here
      </h1>
      <p className="text-sm">
        Your role lets you read safety issues only. If you saw something unsafe,
        tell the safety manager now.
      </p>
    </div>
  );
}

function NewIssue({
  org,
  programmes,
  source,
}: {
  org: string;
  programmes: readonly Programme[];
  source: SourceIncident;
}) {
  if (programmes.length === 0) return <ReadersOnly />;
  const incident = source?.kind === "ok" ? source.incident : null;
  return (
    <div className="max-w-2xl space-y-6">
      <h1 className="text-2xl font-semibold">Report a safety issue</h1>
      <p className="border-border border-l-4 pl-3 text-sm">
        Everybody with access to safety issues in this organisation can read it,
        and sees that you reported it. Private reports are not possible here
        yet.
      </p>
      {incident ? <FromIncident incident={incident} /> : null}
      {source?.kind === "unreadable" ? (
        <p className="text-sm" role="alert">
          The incident could not be opened, so this issue will not be linked to
          it. Name the incident in the description.
        </p>
      ) : null}
      <SafetyForm
        action={`/api/org/${encodeURIComponent(org)}/safety/new`}
        once={randomUUID()}
      >
        {incident ? (
          <input name="incident" type="hidden" value={incident.id} />
        ) : null}
        {programmes.length > 1 ? (
          <SelectField
            draftStart
            id="new-programme"
            label="Programme"
            name="programme"
            options={programmes.map((p) => ({
              id: p.path,
              name: p.name,
            }))}
            required
            value={programmes[0]?.path}
          />
        ) : (
          <input
            aria-label="Programme"
            data-draft-start={programmes[0]?.name}
            name="programme"
            type="hidden"
            value={programmes[0]?.path}
          />
        )}
        <TextField
          hint="A few words, such as: fuel spill at stand 2."
          id="new-title"
          label="Short title"
          max={200}
          name="title"
          required
        />
        <TextField
          hint="What you saw, who or what was in danger, and what was done already."
          id="new-description"
          label="What happened, or what could happen"
          max={20_000}
          name="description"
          rows={6}
        />
        <TextField id="new-location" label="Place" max={200} name="location" />
        <DateField
          id="new-occurred"
          label="Date and time (Grenada)"
          name="occurred"
          type="datetime-local"
        />
        <SafetySubmit>Report the issue</SafetySubmit>
      </SafetyForm>
    </div>
  );
}

export default async function NewSafetyIssuePage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ incident?: string | string[] }>;
}) {
  const { org } = await params;
  const { incident } = await searchParams;
  const incidentId = typeof incident === "string" ? incident : undefined;
  const page = `/${org}/safety/new`;
  const here = incidentId
    ? `${page}?incident=${encodeURIComponent(incidentId)}`
    : page;
  const notice = noticeFromFlash(flashOn(await cookies(), page));
  const session = await requireSession(here);
  const requestsRead = hasRequests(session.accessToken, org);
  const result = await loadNewIssue(session.accessToken, org, incidentId);
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const requests = await requestsRead;
  const base = `/${encodeURIComponent(org)}`;
  const ok = result.kind === "ok" ? result : null;
  const source = ok?.source?.kind === "ok" ? ok.source.incident : null;

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={{ requests, safety: ok !== null || result.kind === "unavailable" }}
      name={session.name}
      org={org}
      title={
        ok
          ? `${ok.organisationName}, report a safety issue`
          : "Report a safety issue"
      }
    >
      <a
        className={QUIET_LINK}
        href={
          source
            ? `${base}/incidents/${encodeURIComponent(source.id)}`
            : `${base}/safety`
        }
      >
        {source ? "Back to the incident" : "All safety issues"}
      </a>
      <FlashNotice notice={notice} />
      {result.kind === "ok" ? (
        <WriterProvider id={session.userId}>
          <NewIssue
            org={org}
            programmes={result.programmes}
            source={result.source}
          />
        </WriterProvider>
      ) : (
        <RefusedNotice kind={result.kind} />
      )}
    </Shell>
  );
}
