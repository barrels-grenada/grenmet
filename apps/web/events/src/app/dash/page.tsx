import type { Metadata } from "next";
import { NoOrganiserAccess } from "@/components/dash/no-organiser-access";
import { OrganiserOverview } from "@/components/dash/organiser-overview";
import { OrganiserVerificationNotice } from "@/components/dash/organiser-verification-notice";
import { rememberedEvent } from "@/data/event-choice";
import { getManagedOrganiser, getSettlementSummaries } from "@/data/events-api";
import { requireViewer } from "@/data/viewer";
import { listVolunteerInvites } from "@/data/volunteer-actions";
import { doorTeamOf, nextEventOf } from "@/lib/next-event";

/** Organiser data is per-user and live; never prerender it. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Organiser overview" };

export default async function DashOverviewPage() {
  const viewer = await requireViewer("/dash");
  const managed = await getManagedOrganiser();
  if (!managed) {
    return <NoOrganiserAccess />;
  }

  const settlement = await getSettlementSummaries();
  const event = await rememberedEvent(managed.listings);
  const now = new Date();
  // The door team is the next ticketed event's volunteer links. A member who
  // may not read them (or an organiser with no organisation) gets no door rows.
  const next = nextEventOf(managed.listings, now);
  const door =
    next?.admission === "ticketed"
      ? doorTeamOf(await listVolunteerInvites(next.id), now)
      : null;

  return (
    <OrganiserOverview
      door={door}
      event={event}
      listings={managed.listings}
      notice={
        managed.organiser.verified ? null : (
          <OrganiserVerificationNotice name={managed.organiser.name} />
        )
      }
      now={now}
      organiser={managed.organiser}
      organisers={managed.organisers}
      settlement={settlement}
      viewerAccount={viewer.accountId}
      viewerName={viewer.name}
    />
  );
}
