import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { SendNoticeForm } from "@/components/send-notice-form";
import { loadNoticeTargets } from "@/lib/hr-notices";

export const metadata: Metadata = {
  title: "Send a notice",
};

export const dynamic = "force-dynamic";

/**
 * Send a notice to a department or role at `/<orgSlug>/notices`. FastAPI
 * decides who may send; a refusal draws no form at all.
 */
export default async function NoticesPage({
  params,
}: {
  params: Promise<{ orgSlug: string }>;
}) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "notices");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadNoticeTargets(accessToken, organisation.id);

  return (
    <OrganisationPage>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Send a notice"
      >
        <p className="text-muted-foreground text-sm">
          A short message to a department or to everyone with a role. It arrives
          in their notifications, and by email if they have that on.
        </p>
      </MyScreenHeader>
      <Body load={load} orgSlug={organisation.slug} />
    </OrganisationPage>
  );
}

function Body({
  load,
  orgSlug,
}: {
  load: Awaited<ReturnType<typeof loadNoticeTargets>>;
  orgSlug: string;
}) {
  if (!load.ok) {
    return load.reason === "not-allowed" ? (
      <p className="text-muted-foreground">
        You do not have permission to send notices in this organisation. Ask an
        administrator if you need it.
      </p>
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the departments and roles just now. Refresh the page
        to try again.
      </p>
    );
  }
  const { departments, roles } = load.targets;
  if (departments.length === 0 && roles.length === 0) {
    return (
      <p className="text-muted-foreground">
        This organisation has no departments or roles to send to yet.
      </p>
    );
  }
  return <SendNoticeForm orgSlug={orgSlug} targets={load.targets} />;
}
