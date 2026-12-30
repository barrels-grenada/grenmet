import type { Metadata } from "next";
import Link from "next/link";
import { DashShell } from "@/components/dash/dash-shell";
import { emptyDraft } from "@/components/dash/event-draft";
import { EventEditor } from "@/components/dash/event-editor";
import { NoOrganiserAccess } from "@/components/dash/no-organiser-access";
import { getManagedOrganiser } from "@/data/events-api";
import { requireViewer } from "@/data/viewer";

/** Organiser data is per-user and live; never prerender it. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "New event" };

export default async function NewEventPage() {
  const viewer = await requireViewer("/dash/events/new");
  const managed = await getManagedOrganiser();
  if (!managed) {
    return <NoOrganiserAccess />;
  }
  return (
    <DashShell
      currentOrganiser={managed.organiser.slug}
      eventName="New event"
      organisers={managed.organisers}
      viewerAccount={viewer.accountId}
      viewerName={viewer.name}
    >
      <div className="mx-auto max-w-7xl space-y-6">
        <div>
          <Link
            className="text-caption text-muted-foreground hover:underline"
            href="/dash/events"
          >
            ← My events
          </Link>
          <h1 className="font-display text-heading-base mt-1 font-semibold">
            Create an event
          </h1>
        </div>
        <EventEditor
          initial={emptyDraft(new Date())}
          listingId={null}
          organisationId={managed.organiser.organisationId ?? null}
        />
      </div>
    </DashShell>
  );
}
