import type { Metadata } from "next";
import { HubLinks } from "@/components/hub-links";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { FILED_LINKS, FORM_LINKS } from "@/lib/hr-screens";

export const metadata: Metadata = {
  title: "Forms",
};

export const dynamic = "force-dynamic";

interface Props {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The forms hub at `/<orgSlug>/forms`. The slug is checked against the
 * person's own organisations first; each screen it links to decides access
 * itself.
 */
export default async function FormsPage({ params }: Props) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "forms");
  if (!gate.ready) {
    return gate.page;
  }
  const { organisation, organisations } = gate;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="HR forms"
      >
        <p className="text-muted-foreground text-sm">
          Fill in a form, sign it and send it. The signed copy is kept under My
          signature.
        </p>
      </MyScreenHeader>
      <HubLinks
        label="HR forms"
        links={FORM_LINKS}
        orgSlug={organisation.slug}
      />
      <section aria-labelledby="filed" className="space-y-4 border-t pt-6">
        <h2 className="text-lg font-semibold" id="filed">
          Drafts and forms you sent
        </h2>
        <HubLinks
          label="Drafts and forms you sent"
          links={FILED_LINKS}
          orgSlug={organisation.slug}
        />
      </section>
    </OrganisationPage>
  );
}
