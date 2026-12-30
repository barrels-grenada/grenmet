import type { Metadata } from "next";
import Link from "next/link";
import { DashShell } from "@/components/dash/dash-shell";
import { NoOrganiserAccess } from "@/components/dash/no-organiser-access";
import { OrganiserLogo } from "@/components/dash/organiser-logo";
import { OrganiserSettingsForm } from "@/components/dash/organiser-settings-form";
import { rememberedEvent } from "@/data/event-choice";
import { getManagedOrganiser } from "@/data/events-api";
import { requireViewer } from "@/data/viewer";

/** The profile is live and per-organiser; never prerender it. */
export const dynamic = "force-dynamic";

export const metadata: Metadata = { title: "Settings" };

/**
 * Organiser settings: the public profile (name, bio, links) and the logo.
 * The brand colour has its own issue and is not edited here.
 */
export default async function SettingsPage() {
  const viewer = await requireViewer("/dash/settings");
  const managed = await getManagedOrganiser();
  if (!managed) {
    return <NoOrganiserAccess />;
  }
  const { organiser } = managed;

  return (
    <DashShell
      currentOrganiser={organiser.slug}
      event={await rememberedEvent(managed.listings)}
      eventName={organiser.name}
      organisers={managed.organisers}
      viewerAccount={viewer.accountId}
      viewerName={viewer.name}
    >
      <div className="mx-auto max-w-4xl space-y-6">
        <div className="flex flex-wrap items-end justify-between gap-4">
          <div>
            <h1 className="font-display text-heading-base font-semibold">
              Settings
            </h1>
            <p className="text-body text-muted-foreground">
              How {organiser.name} appears to people on Barrels Events.
            </p>
          </div>
          <Link
            className="text-body text-primary font-medium underline-offset-4 hover:underline"
            href={`/o/${encodeURIComponent(organiser.slug)}`}
          >
            View public page
          </Link>
        </div>

        {organiser.verified ? null : (
          <p
            className="border-border bg-muted text-body rounded-2xl border p-4"
            role="note"
          >
            You can edit the profile once Barrels approves {organiser.name}.
          </p>
        )}

        {/* Keyed by organiser: switching organisers remounts the editors, so
            edits typed for one organiser are never saved into another. */}
        <OrganiserSettingsForm
          bio={organiser.bio}
          canEdit={organiser.verified}
          key={`profile-${organiser.slug}`}
          links={organiser.links}
          name={organiser.name}
          organiserSlug={organiser.slug}
        />

        <OrganiserLogo
          initialFileId={organiser.logoFileId ?? null}
          key={`logo-${organiser.slug}`}
          organisationId={organiser.organisationId ?? null}
          organiserSlug={organiser.slug}
        />
      </div>
    </DashShell>
  );
}
