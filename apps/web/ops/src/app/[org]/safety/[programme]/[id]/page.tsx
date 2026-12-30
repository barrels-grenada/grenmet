import type { Metadata } from "next";
import { cookies } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { FlashNotice } from "@/components/flash-notice";
import { Actions } from "@/components/safety/actions";
import { Investigation } from "@/components/safety/investigation";
import {
  DateField,
  Fold,
  LINK,
  Prose,
  QUIET_LINK,
  RefusedNotice,
  Section,
  TextField,
} from "@/components/safety/parts";
import { Risk } from "@/components/safety/risk";
import { SafetyForm, SafetySubmit } from "@/components/safety/safety-form";
import { Closing, NextStep, Steps } from "@/components/safety/stage";
import { Shell } from "@/components/shell";
import { WriterProvider } from "@/components/writer";
import { hasRequests } from "@/lib/menu";
import { flashOn, noticeFromFlash } from "@/lib/notice";
import type { IssuePage } from "@/lib/safety/load";
import { loadIssue } from "@/lib/safety/load";
import { seenPrint } from "@/lib/safety/seen";
import { localInput, when, whoFor } from "@/lib/safety/words";
import type { Rights } from "@/lib/safety/work";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

/** Never the issue's own title: a tab, a history list and a shared screen show it. */
export const metadata: Metadata = { title: "Safety issue" };

function Source({ issue, org }: { issue: IssuePage["issue"]; org: string }) {
  const { source } = issue;
  if (!source) return null;
  if (!source.available || source.kind !== "incidents.incident") {
    return (
      <p className="text-muted-foreground text-sm">
        Raised from another record that you cannot see.
      </p>
    );
  }
  return (
    <p className="text-sm wrap-anywhere">
      Raised from the incident{" "}
      <a
        className={`${LINK} underline`}
        href={`/${encodeURIComponent(org)}/incidents/${encodeURIComponent(source.id)}`}
      >
        {source.title}
      </a>
    </p>
  );
}

function Report({
  api,
  issue,
  org,
  rights,
}: {
  api: string;
  issue: IssuePage["issue"];
  org: string;
  rights: Rights;
}) {
  return (
    <Section id="report" title="What was reported">
      {issue.description ? (
        <Prose>{issue.description}</Prose>
      ) : (
        <p className="text-muted-foreground text-sm">No description.</p>
      )}
      <dl className="grid gap-x-6 gap-y-3 text-sm sm:grid-cols-3">
        <div className="min-w-0">
          <dt className="text-muted-foreground">Place</dt>
          <dd className="wrap-anywhere">{issue.location ?? "Not given"}</dd>
        </div>
        <div>
          <dt className="text-muted-foreground">Happened</dt>
          <dd>{issue.occurred_at ? when(issue.occurred_at) : "Not given"}</dd>
        </div>
        <div className="min-w-0">
          <dt className="text-muted-foreground">Reported</dt>
          <dd className="wrap-anywhere">
            {when(issue.created_at)}
            {issue.reported_by_name ? ` by ${issue.reported_by_name}` : ""}
          </dd>
        </div>
      </dl>
      <Source issue={issue} org={org} />
      {issue.status === "closed" || !rights.write ? null : (
        <Fold title="Change the report">
          <SafetyForm
            action={`${api}/details`}
            seen={seenPrint(issue, "details")}
          >
            <TextField
              id="details-title"
              label="Short title"
              max={200}
              name="title"
              required
              value={issue.title}
            />
            <TextField
              id="details-description"
              label="What happened, or what could happen"
              max={20_000}
              name="description"
              rows={5}
              value={issue.description}
            />
            <TextField
              id="details-location"
              label="Place"
              max={200}
              name="location"
              value={issue.location}
            />
            <DateField
              id="details-occurred"
              label="Date and time (Grenada)"
              name="occurred"
              type="datetime-local"
              value={localInput(issue.occurred_at)}
            />
            <SafetySubmit>Save the changes</SafetySubmit>
          </SafetyForm>
        </Fold>
      )}
    </Section>
  );
}

export default async function SafetyIssuePage({
  params,
}: {
  params: Promise<{ id: string; org: string; programme: string }>;
}) {
  const { id, org, programme } = await params;
  const here = `/${org}/safety/${programme}/${id}`;
  const notice = noticeFromFlash(flashOn(await cookies(), here));
  const session = await requireSession(here);
  const requestsRead = hasRequests(session.accessToken, org);
  const result = await loadIssue(session, org, { id, programme });
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const requests = await requestsRead;
  const list = `/${encodeURIComponent(org)}/safety?programme=${encodeURIComponent(programme)}`;

  if (result.kind !== "ok") {
    return (
      <Shell
        account={session.userId}
        email={session.email}
        menu={{ requests, safety: result.kind === "unavailable" }}
        name={session.name}
        org={org}
        title="Safety issue"
      >
        <FlashNotice notice={notice} />
        <RefusedNotice kind={result.kind} />
      </Shell>
    );
  }

  const { factors, grid, issue, people, rights } = result;
  const me = session.userId;
  const api = `/api/org/${encodeURIComponent(org)}/safety/${encodeURIComponent(programme)}/${encodeURIComponent(id)}`;
  const who = whoFor(me);
  const late = issue.overdue_actions ?? 0;

  return (
    <Shell
      account={session.userId}
      email={session.email}
      menu={{ requests, safety: true }}
      name={session.name}
      org={org}
      title={`${result.organisationName}, ${issue.reference}`}
    >
      <a className={QUIET_LINK} href={list}>
        All safety issues
      </a>
      <FlashNotice notice={notice} />
      <header className="space-y-1">
        <p className="text-muted-foreground text-sm">
          {result.programme.name}, {issue.reference}
        </p>
        <h1 className="max-w-4xl text-2xl font-semibold text-balance wrap-anywhere">
          {issue.title}
        </h1>
        {late ? (
          <p className="pt-1 text-sm">
            <a
              className="border-destructive bg-destructive/10 inline-flex min-h-11 items-center rounded-md border px-3 font-semibold underline-offset-4 hover:underline"
              href="#actions"
            >
              {late === 1
                ? "1 corrective action is late"
                : `${late} corrective actions are late`}
            </a>
          </p>
        ) : null}
      </header>
      <Steps issue={issue} />
      <WriterProvider id={me}>
        <NextStep api={api} issue={issue} rights={rights} />
        <Report api={api} issue={issue} org={org} rights={rights} />
        <Risk
          api={api}
          grid={grid}
          issue={issue}
          me={me}
          rights={rights}
          who={who}
        />
        <Investigation
          api={api}
          factors={factors}
          issue={issue}
          me={me}
          rights={rights}
          who={who}
        />
        <Actions
          api={api}
          issue={issue}
          me={me}
          people={people}
          rights={rights}
          who={who}
        />
        <Closing api={api} issue={issue} rights={rights} />
      </WriterProvider>
    </Shell>
  );
}
