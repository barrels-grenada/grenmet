import type { IncidentPage } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { notFound, redirect } from "next/navigation";
import { COMPACT_LINK } from "@/components/controls";
import { Shell } from "@/components/shell";
import { loadIncidentList } from "@/lib/actions";
import { hasSafety } from "@/lib/safety/load";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Incidents" };

const FILTERS = [
  { label: "Open", value: "open" },
  { label: "Drafts", value: "draft" },
  { label: "Closed", value: "closed" },
] as const;

type Status = (typeof FILTERS)[number]["value"];

function parseStatus(value: string | undefined): Status {
  return FILTERS.find((f) => f.value === value)?.value ?? "open";
}

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function IncidentList({
  base,
  page,
  status,
}: {
  base: string;
  page: IncidentPage;
  status: Status;
}) {
  if (page.data.length === 0) {
    return <p className="text-muted-foreground">No {status} incidents.</p>;
  }
  return (
    <ul aria-label="Incidents" className="min-w-0 space-y-2">
      {page.data.map((incident) => (
        <li className="bg-card rounded-md border p-4" key={incident.id}>
          <a
            className="font-medium underline-offset-2 hover:underline max-lg:inline-flex max-lg:min-h-11 max-lg:items-center"
            href={`${base}/incidents/${encodeURIComponent(incident.id)}`}
          >
            {incident.reference}: {incident.title}
          </a>
          <p className="text-muted-foreground text-sm">
            {incident.status}
            {incident.exercise ? ", exercise" : ""}
            {incident.location ? `, ${incident.location}` : ""}, occurred{" "}
            {when(incident.occurred_at)}
          </p>
        </li>
      ))}
    </ul>
  );
}

export default async function IncidentsPage({
  params,
  searchParams,
}: {
  params: Promise<{ org: string }>;
  searchParams: Promise<{ status?: string }>;
}) {
  const { org } = await params;
  const status = parseStatus((await searchParams).status);
  const here = `/${org}/incidents`;
  const session = await requireSession(here);
  const safetyMenu = hasSafety(session.accessToken, org);
  const result = await loadIncidentList(session.accessToken, org, status);
  const safety = await safetyMenu;
  if (result.kind === "signed-out")
    redirect(`/signin?returnTo=${encodeURIComponent(here)}`);
  if (result.kind === "not-found") notFound();
  const base = `/${encodeURIComponent(org)}`;

  return (
    <Shell
      account={session.userId}
      email={session.email}
      name={session.name}
      org={org}
      safety={safety}
      title={
        result.kind === "ok"
          ? `${result.organisationName}, incidents`
          : "Incidents"
      }
    >
      <h1 className="text-2xl font-semibold">Incidents</h1>
      <nav aria-label="Incident filter" className="flex flex-wrap gap-2">
        <a className={`hover:bg-muted ${COMPACT_LINK}`} href={base}>
          Back to Now
        </a>
        {FILTERS.map((f) => (
          <a
            aria-current={f.value === status ? "page" : undefined}
            className={`${COMPACT_LINK} ${
              f.value === status
                ? "bg-primary text-primary-foreground"
                : "hover:bg-muted"
            }`}
            href={`${base}/incidents?status=${f.value}`}
            key={f.value}
          >
            {f.label}
          </a>
        ))}
      </nav>
      {result.kind === "ok" ? (
        <IncidentList base={base} page={result.page} status={status} />
      ) : (
        <p role="alert">
          {result.kind === "no-access"
            ? "Incidents are not switched on for this organisation, or your role does not include them."
            : "The incidents could not be loaded. Try again in a moment."}
        </p>
      )}
      {result.kind === "ok" && result.page.count > result.page.data.length ? (
        <p className="text-muted-foreground text-sm">
          Showing the newest {result.page.data.length} of {result.page.count}.
        </p>
      ) : null}
    </Shell>
  );
}
