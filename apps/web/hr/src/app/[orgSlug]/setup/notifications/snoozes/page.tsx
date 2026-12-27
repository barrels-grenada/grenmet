import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { AddSnoozeForm, EndSnoozeForm } from "@/components/snooze-forms";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import { loadNotificationSnoozes } from "@/lib/hr-setup-snoozes";

export const metadata: Metadata = { title: "Snoozes" };

export const dynamic = "force-dynamic";

interface SnoozesProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * Notification snoozes at `/<orgSlug>/setup/notifications/snoozes`: silence a
 * notification for a while, for example during planned maintenance. The API
 * decides who may read and change them (`notifications.manage`).
 */
export default async function SetupSnoozesPage({ params }: SnoozesProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "setup/notifications/snoozes");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const [snoozes, settings] = await Promise.all([
    loadNotificationSnoozes(accessToken, organisation.id),
    loadNotificationSettings(accessToken, organisation.id),
  ]);
  const labels = new Map(
    settings.ok ? settings.settings.map((s) => [s.event_key, s.label]) : []
  );

  let body = <SetupLoadProblem noun="Snoozes" reason="unavailable" />;
  if (!snoozes.ok) {
    body = <SetupLoadProblem noun="Snoozes" reason={snoozes.reason} />;
  } else if (settings.ok) {
    body = (
      <div className="space-y-8">
        <p className="text-muted-foreground">
          A snoozed notification is not sent to anyone until the snooze ends.
          You can end it early. A snooze lasts at most 7 days, and urgent
          notifications, such as warnings, cannot be snoozed.
        </p>
        <section aria-labelledby="active-snoozes" className="space-y-3">
          <h2 className="text-lg font-medium" id="active-snoozes">
            Active snoozes
          </h2>
          {snoozes.snoozes.length === 0 ? (
            <p className="text-muted-foreground">No active snoozes.</p>
          ) : (
            <ul className="space-y-4">
              {snoozes.snoozes.map((snooze) => {
                const label = labels.get(snooze.event_key) ?? snooze.event_key;
                return (
                  <li className="space-y-1" key={snooze.id}>
                    <p className="font-medium">{label}</p>
                    <p className="text-muted-foreground text-sm">
                      {snooze.entity_id
                        ? `${snooze.entity_type}: ${snooze.entity_id}`
                        : "Whole notification"}
                      . Until{" "}
                      <time dateTime={snooze.until}>
                        {snooze.until.slice(0, 16).replace("T", " ")} UTC
                      </time>
                      {snooze.reason ? `. ${snooze.reason}` : ""}
                    </p>
                    <EndSnoozeForm
                      label={label}
                      orgSlug={organisation.slug}
                      snooze={snooze}
                    />
                  </li>
                );
              })}
            </ul>
          )}
        </section>
        <section aria-labelledby="add-snooze" className="space-y-3">
          <h2 className="text-lg font-medium" id="add-snooze">
            Snooze a notification
          </h2>
          <AddSnoozeForm
            events={settings.settings}
            orgSlug={organisation.slug}
          />
        </section>
      </div>
    );
  } else {
    body = <SetupLoadProblem noun="Notifications" reason={settings.reason} />;
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Snoozes"
      >
        <BackLink href={`/${organisation.slug}/setup/notifications`}>
          Back to notifications
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
