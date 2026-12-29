import type { EmployeeDocumentPublic } from "@barrelsgd/api-client";
import type { Metadata } from "next";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import {
  NotGrantedOrganisation,
  OrganisationPage,
} from "@/components/organisation-page";
import { loadMyDocuments } from "@/lib/hr-my-documents";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";

export const metadata: Metadata = {
  title: "My documents",
};

export const dynamic = "force-dynamic";

interface MyDocumentsProps {
  params: Promise<{ orgSlug: string }>;
}

/**
 * The signed-in person's own documents at `/<orgSlug>/me/documents`. Each link
 * goes to the download route, which asks the API again on every click.
 */
export default async function MyDocumentsPage({ params }: MyDocumentsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/documents");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyDocuments(accessToken, organisation.id);

  if (!load.ok && load.reason === "not-granted") {
    return (
      <OrganisationPage account={gate.account}>
        <NotGrantedOrganisation count={organisations.length} />
      </OrganisationPage>
    );
  }

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My documents"
      />
      {load.ok ? (
        <Documents
          count={load.list.count}
          documents={load.list.data}
          orgSlug={organisation.slug}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load your documents just now. Refresh the page to try
          again.
        </p>
      )}
    </OrganisationPage>
  );
}

function Documents({
  count,
  documents,
  orgSlug,
}: {
  count: number;
  documents: EmployeeDocumentPublic[];
  orgSlug: string;
}) {
  return (
    <section aria-labelledby="documents-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="documents-heading">
        Documents on file
      </h2>
      {count > documents.length ? (
        <p className="text-muted-foreground text-sm">
          Showing {documents.length} of {count} documents.
        </p>
      ) : null}
      {documents.length === 0 ? (
        <p className="text-muted-foreground">No documents yet.</p>
      ) : (
        <ul
          aria-label="Documents"
          className="divide-border divide-y rounded-lg border"
        >
          {documents.map((document) => (
            <li
              className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
              key={document.id}
            >
              <div className="space-y-0.5">
                <p className="font-medium">{document.title}</p>
                <p className="text-muted-foreground">
                  {codeLabel(document.category)}
                  {document.expiry_date
                    ? ` · expires ${formatRecordDate(document.expiry_date)}`
                    : ""}
                </p>
              </div>
              {/* A plain link to a route handler: a redirect to storage, not a page. */}
              <a
                aria-label={`Download ${document.title}`}
                className="inline-flex min-h-11 items-center font-medium underline-offset-4 hover:underline"
                href={`/${orgSlug}/me/documents/${document.id}/download`}
              >
                Download
              </a>
            </li>
          ))}
        </ul>
      )}
    </section>
  );
}
