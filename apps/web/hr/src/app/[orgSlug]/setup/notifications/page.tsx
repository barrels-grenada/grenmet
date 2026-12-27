import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";

export const metadata: Metadata = { title: "Notifications" };

export const dynamic = "force-dynamic";

interface NotificationsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Notifications at `/<orgSlug>/setup/notifications`: who is told about leave,
 * rosters and timesheets. The API decides who may read and change them
 * (`notifications.manage`).
 */
export default async function SetupNotificationsPage({
  params,
}: NotificationsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/notifications");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadNotificationSettings(accessToken, organisation.id);

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Notifications"
      >
        <BackLink href={`/${organisation.slug}/setup`}>
          Back to HR setup
        </BackLink>
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`/${organisation.slug}/setup/notifications/snoozes` as Route}
        >
          Snoozes
        </Link>
      </MyScreenHeader>
      {load.ok ? (
        <ul className="space-y-3">
          {load.settings.map((setting) => (
            <li key={setting.event_key}>
              <Link
                className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
                href={
                  `/${organisation.slug}/setup/notifications/${encodeURIComponent(setting.event_key)}` as Route
                }
              >
                {setting.label}
              </Link>
              <p className="text-muted-foreground text-sm">
                {setting.description} {setting.enabled ? "On" : "Off"}
                {setting.customised ? ", customised" : ""}.
              </p>
            </li>
          ))}
        </ul>
      ) : (
        <SetupLoadProblem noun="Notifications" reason={load.reason} />
      )}
    </OrganisationPage>
  );
}
