import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PublishReadSign } from "@/components/read-sign-forms";
import { loadReadSignDocuments } from "@/lib/hr-read-sign";
import { grenadaToday } from "@/lib/read-sign-format";

export const metadata: Metadata = {
  title: "Put out a document",
};

export const dynamic = "force-dynamic";

interface NewDocumentProps {
  params: Promise<{ orgSlug: string }>;
}

/** The form to put out a document, at `/<orgSlug>/read-and-sign/new`. */
export default async function NewDocumentPage({ params }: NewDocumentProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "read-and-sign/new");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  // The list also says whom the person may ask.
  const load = await loadReadSignDocuments(accessToken, organisation.id);
  const allowed = load.ok && load.value.can_publish;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Put out a document"
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`/${organisation.slug}/read-and-sign` as Route}
        >
          All documents to sign
        </Link>
      </MyScreenHeader>
      {load.ok && allowed ? (
        <PublishReadSign
          canAskEveryone={load.value.can_publish_to_everyone}
          departments={load.value.departments}
          orgSlug={organisation.slug}
          today={grenadaToday()}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          {!load.ok && load.reason === "unavailable"
            ? "We could not load this form just now. Refresh the page to try again."
            : "You cannot put out documents in this organisation."}
        </p>
      )}
    </OrganisationPage>
  );
}
