import type {
  ReadSignConfirmationList,
  ReadSignConfirmationPublic,
} from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import {
  loadReadSignConfirmations,
  READ_SIGN_PAGE_SIZE,
} from "@/lib/hr-read-sign";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, isUuid, pickPage } from "@/lib/page-query";
import { grenadaTime } from "@/lib/read-sign-format";

export const metadata: Metadata = {
  title: "All confirmations",
};

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm underline underline-offset-4";

interface ConfirmationsProps {
  params: Promise<{ documentId: string; orgSlug: string }>;
  searchParams: Promise<{ page?: QueryValue; version?: QueryValue }>;
}

/**
 * The proof, at `/<orgSlug>/read-and-sign/<id>/confirmations`: who confirmed
 * each version, by name, time and department at that time, also people who
 * moved or left. FastAPI bounds it by the departments the person follows up on.
 */
export default async function ConfirmationsPage({
  params,
  searchParams,
}: ConfirmationsProps) {
  const { documentId, orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(
    orgSlug,
    `read-and-sign/${documentId}/confirmations`
  );
  if (!gate.ready) {
    return gate.page;
  }
  if (!isUuid(documentId)) {
    notFound();
  }
  const { accessToken, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const load = await loadReadSignConfirmations(accessToken, documentId, {
    page,
    version: first(query.version) ? pickPage(query.version) : undefined,
  });
  if (
    load.ok
      ? load.value.organisation_id !== organisation.id
      : load.reason === "not-granted"
  ) {
    notFound();
  }
  const document = `/${organisation.slug}/read-and-sign/${documentId}`;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={load.ok ? load.value.title : "All confirmations"}
      >
        <Link className={LINK_CLASS} href={document as Route}>
          Back to the document
        </Link>
      </MyScreenHeader>
      {load.ok ? (
        <Confirmations
          list={load.value}
          page={page}
          path={`${document}/confirmations`}
        />
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load the confirmations just now. Refresh the page to try
          again.
        </p>
      )}
    </OrganisationPage>
  );
}

/** Which account confirmed, and its name now when that is not the signed one. */
function accountWords(item: ReadSignConfirmationPublic): string {
  const account = `Account ${item.user_id.slice(0, 8)}`;
  if (item.account_name === item.signer_name) {
    return account;
  }
  return item.account_name
    ? `${account}, now named ${item.account_name}`
    : `${account}, now without a name`;
}

function Confirmations({
  list,
  page,
  path,
}: {
  list: ReadSignConfirmationList;
  page: number;
  path: string;
}) {
  const shown = list.versions.find(
    (version) => version.number === list.version_number
  );
  return (
    <>
      <nav aria-label="Versions">
        <ul className="flex flex-wrap gap-x-6">
          {list.versions.map((version) => (
            <li key={version.number}>
              <Link
                aria-current={
                  version.number === list.version_number ? "page" : undefined
                }
                className="text-muted-foreground aria-[current=page]:text-foreground inline-flex min-h-11 items-center text-sm underline underline-offset-4 aria-[current=page]:font-semibold"
                href={hrefWith(path, { version: String(version.number) })}
              >
                Version {version.number}: {version.confirmed} confirmed
              </Link>
            </li>
          ))}
        </ul>
      </nav>
      <section aria-labelledby="confirmed-heading" className="space-y-3">
        <h2 className="text-lg font-semibold" id="confirmed-heading">
          Who confirmed version {list.version_number}
        </h2>
        <p className="text-muted-foreground text-sm">
          The name, time and department are as they were at that time, also for
          people who moved or left. The account is the one that confirmed.
        </p>
        {shown ? (
          <p className="text-muted-foreground text-sm break-all">
            File fingerprint (SHA-256): {shown.file_sha256}
          </p>
        ) : null}
        {list.count === 0 ? (
          <p className="text-muted-foreground">
            Nobody has confirmed this version.
          </p>
        ) : null}
        {list.data.length > 0 ? (
          <ul className="divide-border divide-y rounded-lg border">
            {list.data.map((item) => (
              <li className="px-4 py-3 text-sm" key={item.id}>
                <p className="font-medium break-words">{item.signer_name}</p>
                <p className="text-muted-foreground">
                  {item.department_name} · {grenadaTime(item.confirmed_at)}
                </p>
                <p className="text-muted-foreground">{accountWords(item)}</p>
              </li>
            ))}
          </ul>
        ) : null}
        <PageLinks
          hrefFor={(next) =>
            hrefWith(path, {
              page: String(next),
              version: String(list.version_number),
            })
          }
          label="Confirmation pages"
          page={page}
          pages={Math.ceil(list.count / READ_SIGN_PAGE_SIZE)}
        />
      </section>
    </>
  );
}
