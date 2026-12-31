import type { ReadSignDocumentPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { loadReadSignDocuments, READ_SIGN_PAGE_SIZE } from "@/lib/hr-read-sign";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";
import { grenadaToday, progressWords } from "@/lib/read-sign-format";

export const metadata: Metadata = {
  title: "Documents to sign",
};

export const dynamic = "force-dynamic";

interface DocumentsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue; withdrawn?: QueryValue }>;
}

/**
 * Documents put out to read and sign, for HR and managers, at
 * `/<orgSlug>/read-and-sign`. FastAPI decides which documents and whose
 * confirmations are counted.
 */
export default async function ReadAndSignPage({
  params,
  searchParams,
}: DocumentsProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, "read-and-sign");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const withdrawn = first(query.withdrawn) === "1";
  const load = await loadReadSignDocuments(accessToken, organisation.id, {
    page,
    withdrawn,
  });
  const path = `/${organisation.slug}/read-and-sign`;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Documents to sign"
      >
        <p className="text-muted-foreground text-sm">
          Documents staff must read and confirm, and how far they are.
        </p>
      </MyScreenHeader>
      {load.ok ? (
        <>
          {load.value.can_publish ? (
            <Link
              className="bg-primary text-primary-foreground inline-flex min-h-11 items-center self-start rounded-md px-4 text-sm font-medium"
              href={`${path}/new` as Route}
            >
              Put out a document
            </Link>
          ) : null}
          <Documents
            count={load.value.count}
            documents={load.value.data}
            path={path}
          />
          <PageLinks
            hrefFor={(next) =>
              hrefWith(path, {
                page: String(next),
                withdrawn: withdrawn ? "1" : undefined,
              })
            }
            label="Document pages"
            page={page}
            pages={Math.ceil(load.value.count / READ_SIGN_PAGE_SIZE)}
          />
          <Link
            className="inline-flex min-h-11 items-center self-start text-sm underline underline-offset-4"
            href={hrefWith(path, { withdrawn: withdrawn ? undefined : "1" })}
          >
            {withdrawn ? "Hide withdrawn documents" : "Show withdrawn too"}
          </Link>
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          {load.reason === "not-granted"
            ? "This page is for HR and managers. Your own documents are under Read and sign."
            : "We could not load the documents just now. Refresh the page to try again."}
        </p>
      )}
    </OrganisationPage>
  );
}

function Documents({
  count,
  documents,
  path,
}: {
  count: number;
  documents: ReadSignDocumentPublic[];
  path: string;
}) {
  if (documents.length === 0) {
    return count > 0 ? null : (
      <p className="text-muted-foreground">
        No document is out to read and sign.
      </p>
    );
  }
  const today = grenadaToday();
  return (
    <ul className="divide-border divide-y rounded-lg border">
      {documents.map((item) => {
        const late =
          !item.withdrawn_at &&
          (item.confirmed ?? 0) < (item.needed ?? 0) &&
          item.due_on < today;
        return (
          <li className="space-y-1 px-4 py-3 text-sm" key={item.id}>
            <div className="flex flex-wrap items-center gap-2">
              <Link
                className="inline-flex min-h-11 items-center font-medium break-words underline underline-offset-4"
                href={`${path}/${item.id}` as Route}
              >
                {item.title}
              </Link>
              {item.withdrawn_at ? (
                <Badge variant="solid-light">Withdrawn</Badge>
              ) : null}
              {late ? <Badge variant="solid-error">Late</Badge> : null}
            </div>
            <p>{progressWords(item.confirmed, item.needed)}</p>
            <p className="text-muted-foreground">
              Version {item.version_number} · confirm by{" "}
              {formatRecordDate(item.due_on)}
            </p>
          </li>
        );
      })}
    </ul>
  );
}
