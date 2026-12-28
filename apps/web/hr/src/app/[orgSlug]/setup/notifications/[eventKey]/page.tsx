import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { NotificationForm } from "@/components/notification-form";
import { OrganisationPage } from "@/components/organisation-page";
import { BackLink, SetupLoadProblem } from "@/components/setup-screen";
import { loadNotificationSettings } from "@/lib/hr-setup-notifications";
import { decodeParam } from "@/lib/route-param";

export const metadata: Metadata = { title: "Edit notification" };

export const dynamic = "force-dynamic";

interface NotificationProps {
  params: Promise<{ eventKey: string; orgSlug: string }>;
}

/** One notification, read from the organisation's own list (there is no per-event read). */
export default async function SetupNotificationPage({
  params,
}: NotificationProps) {
  const { eventKey: rawKey, orgSlug } = await params;
  const eventKey = decodeParam(rawKey);
  if (eventKey === null) {
    notFound();
  }
  const gate = await openMyScreen(orgSlug, "setup/notifications");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadNotificationSettings(accessToken, organisation.id);
  const setting = load.ok
    ? load.settings.find((item) => item.event_key === eventKey)
    : undefined;

  let body = (
    <p className="text-muted-foreground">
      This notification is not in this organisation.
    </p>
  );
  if (!load.ok) {
    body = <SetupLoadProblem noun="Notifications" reason={load.reason} />;
  } else if (setting) {
    body = <NotificationForm orgSlug={organisation.slug} setting={setting} />;
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={setting?.label ?? "Edit notification"}
      >
        <BackLink href={`/${organisation.slug}/setup/notifications`}>
          Back to notifications
        </BackLink>
      </MyScreenHeader>
      {body}
    </OrganisationPage>
  );
}
