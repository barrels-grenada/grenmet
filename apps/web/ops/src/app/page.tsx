import type { Route } from "next";
import Link from "next/link";
import { redirect } from "next/navigation";
import { ServiceLinks } from "@/components/services/service-links";
import { Shell } from "@/components/shell";
import { ReportLink } from "@/components/tickets/report-link";
import { listMyMemberships } from "@/lib/api";
import { hasServices, readServiceRights } from "@/lib/service-rights";
import { requireSession } from "@/lib/session";

export const dynamic = "force-dynamic";

export default async function Home() {
  const session = await requireSession("/");
  let memberships: Awaited<ReturnType<typeof listMyMemberships>> | null = null;
  try {
    memberships = await listMyMemberships(session.accessToken);
  } catch {
    memberships = null;
  }
  const active = (memberships ?? []).filter((m) => m.status === "active");
  if (active.length === 1 && active[0]) {
    redirect(`/${active[0].organisation.slug}` as Route);
  }

  const services = await readServiceRights();
  return (
    <Shell
      account={session.userId}
      email={session.email}
      name={session.name}
      title="Your organisations"
    >
      {services?.tickets ? <ReportLink /> : null}
      <ServiceLinks rights={services} />
      <Organisations
        hasServices={hasServices(services)}
        memberships={memberships === null ? null : active}
      />
    </Shell>
  );
}

function Organisations({
  hasServices: services,
  memberships,
}: {
  /** The person has an airport service, which needs no organisation. */
  hasServices: boolean;
  memberships: Awaited<ReturnType<typeof listMyMemberships>> | null;
}) {
  if (memberships === null) {
    return (
      <p role="alert">
        Could not load your organisations. Try again in a moment.
      </p>
    );
  }
  if (memberships.length === 0) {
    if (services) return null;
    return (
      <p>No organisation yet. Ask your organisation's owner to add you.</p>
    );
  }
  return (
    <ul className="space-y-2">
      {memberships.map((m) => (
        <li key={m.membership_id}>
          <Link
            className="underline underline-offset-4"
            href={`/${m.organisation.slug}` as Route}
          >
            {m.organisation.name}
          </Link>
        </li>
      ))}
    </ul>
  );
}
