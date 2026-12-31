import { Button } from "@barrelsgd/ui/components/ui/button";
import { Input } from "@barrelsgd/ui/components/ui/input";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { DOCUMENT_PAGE_SIZE } from "@/lib/document-shared";
import { loadDocumentPeople } from "@/lib/hr-documents";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, pickPage } from "@/lib/page-query";

export const metadata: Metadata = { title: "Staff documents" };

export const dynamic = "force-dynamic";

const SEARCH_MAX = 100;

interface StaffDocumentsProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue; q?: QueryValue }>;
}

/**
 * The people whose documents the caller may see, at `/<orgSlug>/documents`: HR sees all
 * kinds, a supervisor certificates, licences and qualifications. The API decides both.
 */
export default async function StaffDocumentsPage({
  params,
  searchParams,
}: StaffDocumentsProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "documents");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const query = await searchParams;
  const search = (first(query.q) ?? "").trim().slice(0, SEARCH_MAX);
  const page = pickPage(query.page);
  const load = await loadDocumentPeople(
    accessToken,
    organisation.id,
    search,
    page
  );
  const path = `/${organisation.slug}/documents`;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Staff documents"
      />
      <form className="flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="space-y-1" htmlFor="document-person">
          <span>Find a person</span>
          <Input
            className="min-h-11"
            defaultValue={search}
            id="document-person"
            key={search}
            maxLength={SEARCH_MAX}
            name="q"
            type="search"
          />
        </label>
        <Button className="min-h-11" type="submit" variant="outline">
          Search
        </Button>
      </form>
      {load.ok ? (
        <section aria-label="People" className="space-y-3">
          <p className="text-muted-foreground text-sm">
            Only people whose documents you may see are listed.
          </p>
          {load.value.count === 0 ? <p>Nobody found.</p> : null}
          {load.value.data.length > 0 ? (
            <ul className="divide-border divide-y rounded-lg border">
              {load.value.data.map((person) => (
                <li key={person.user_id}>
                  <Link
                    className="flex min-h-11 items-center px-4 py-2 text-sm font-medium underline underline-offset-4"
                    href={`${path}/${person.user_id}` as Route}
                  >
                    {person.name}
                  </Link>
                </li>
              ))}
            </ul>
          ) : null}
          <PageLinks
            hrefFor={(next) =>
              hrefWith(path, { page: String(next), q: search })
            }
            label="Pages of people"
            page={page}
            pages={Math.ceil(load.value.count / DOCUMENT_PAGE_SIZE)}
          />
        </section>
      ) : (
        <p className="text-muted-foreground" role="alert">
          {load.reason === "unavailable"
            ? "We could not load the list just now. Refresh the page to try again."
            : "You cannot see staff documents in this organisation."}
        </p>
      )}
    </OrganisationPage>
  );
}
