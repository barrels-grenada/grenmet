import type {
  ReadSignDocumentPublic,
  ReadSignReaderList,
  ReadSignReaderPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata, Route } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { DownloadNotice } from "@/components/download-notice";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import {
  PublishReadSign,
  RemindReadSign,
  WithdrawReadSign,
} from "@/components/read-sign-forms";
import type { HrLoad } from "@/lib/hr-load";
import {
  loadReadSignDocument,
  loadReadSignDocuments,
  loadReadSignReaders,
  READ_SIGN_PAGE_SIZE,
} from "@/lib/hr-read-sign";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first, hrefWith, isUuid, pickPage } from "@/lib/page-query";
import {
  grenadaTime,
  grenadaToday,
  progressWords,
} from "@/lib/read-sign-format";

export const metadata: Metadata = {
  title: "Document to sign",
};

export const dynamic = "force-dynamic";

interface DocumentProps {
  params: Promise<{ documentId: string; orgSlug: string }>;
  searchParams: Promise<{
    download?: QueryValue;
    page?: QueryValue;
    waiting?: QueryValue;
  }>;
}

/**
 * One document at `/<orgSlug>/read-and-sign/<id>`: who has confirmed it, a
 * reminder, a new version and the withdrawal. FastAPI says which of these the
 * person may do and checks again on each.
 */
export default async function DocumentPage({
  params,
  searchParams,
}: DocumentProps) {
  const { documentId, orgSlug } = await params;
  const query = await searchParams;
  const gate = await openMyScreen(orgSlug, `read-and-sign/${documentId}`);
  if (!gate.ready) {
    return gate.page;
  }
  if (!isUuid(documentId)) {
    notFound();
  }
  const { accessToken, organisation, organisations } = gate;
  const page = pickPage(query.page);
  const waiting = first(query.waiting) === "1";
  const load = await loadReadSignDocument(accessToken, documentId);
  if (!load.ok && load.reason === "not-granted") {
    notFound();
  }
  const path = `/${organisation.slug}/read-and-sign/${documentId}`;

  if (!load.ok) {
    return (
      <OrganisationPage account={gate.account}>
        <MyScreenHeader
          count={organisations.length}
          organisationName={organisation.name}
          title="Document to sign"
        />
        <p className="text-muted-foreground" role="alert">
          We could not load this document just now. Refresh the page to try
          again.
        </p>
      </OrganisationPage>
    );
  }
  // A document of another organisation of the same person has its own address.
  if (load.value.organisation_id !== organisation.id) {
    notFound();
  }
  // The counts are there only for somebody who may see who confirmed.
  const readers =
    typeof load.value.needed === "number"
      ? await loadReadSignReaders(accessToken, documentId, { page, waiting })
      : null;
  // A new version can come out between the two reads: show the one the names are of.
  const document = readers?.ok ? readers.value.document : load.value;
  // The new one can be for people whose answers this person may not see.
  const seesReaders = typeof document.needed === "number";
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title={document.title}
      >
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`/${organisation.slug}/read-and-sign` as Route}
        >
          All documents to sign
        </Link>
      </MyScreenHeader>
      <DownloadNotice reason={query.download} />
      <Summary document={document} path={path} />
      {document.can_remind ? (
        <RemindReadSign documentId={document.id} orgSlug={organisation.slug} />
      ) : null}
      {readers && seesReaders ? (
        <ReadersSection
          load={readers}
          page={page}
          path={path}
          waiting={waiting}
        />
      ) : null}
      {document.can_publish ? (
        <NewVersion
          accessToken={accessToken}
          document={document}
          organisationId={organisation.id}
          orgSlug={organisation.slug}
        />
      ) : null}
      {document.can_withdraw ? (
        <details>
          <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
            Withdraw this document
          </summary>
          <WithdrawReadSign
            documentId={document.id}
            orgSlug={organisation.slug}
          />
        </details>
      ) : null}
    </OrganisationPage>
  );
}

function Summary({
  document,
  path,
}: {
  document: ReadSignDocumentPublic;
  path: string;
}) {
  const audience = document.everyone
    ? "Everybody in the organisation"
    : document.departments.map((item) => item.name).join(", ");
  return (
    <section aria-label="Document" className="space-y-1 text-sm">
      {document.withdrawn_at ? (
        <Badge variant="solid-light">Withdrawn</Badge>
      ) : null}
      <p className="text-base font-medium">
        {progressWords(document.confirmed, document.needed)}
      </p>
      <p className="text-muted-foreground">
        Version {document.version_number}, put out{" "}
        {grenadaTime(document.published_at)} · confirm by{" "}
        {formatRecordDate(document.due_on)}
      </p>
      <p className="text-muted-foreground">For: {audience}</p>
      {document.change_note ? (
        <p className="break-words whitespace-pre-line">
          {document.change_note}
        </p>
      ) : null}
      <a
        className="inline-flex min-h-11 items-center font-medium underline underline-offset-4"
        href={`${path}/download`}
      >
        Open the file
      </a>
    </section>
  );
}

function ReadersSection({
  load,
  page,
  path,
  waiting,
}: {
  load: HrLoad<ReadSignReaderList>;
  page: number;
  path: string;
  waiting: boolean;
}) {
  return (
    <section aria-labelledby="readers-heading" className="space-y-3">
      <h2 className="text-lg font-semibold" id="readers-heading">
        Who has confirmed
      </h2>
      <Link
        className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
        href={hrefWith(path, { waiting: waiting ? undefined : "1" })}
      >
        {waiting ? "Show everybody" : "Show only who has not confirmed"}
      </Link>
      <p>
        <Link
          className="inline-flex min-h-11 items-center text-sm underline underline-offset-4"
          href={`${path}/confirmations` as Route}
        >
          All confirmations, also of earlier versions and people who left
        </Link>
      </p>
      {load.ok ? (
        <>
          <Readers
            count={load.value.count}
            readers={load.value.data}
            waiting={waiting}
          />
          <PageLinks
            hrefFor={(next) =>
              hrefWith(path, {
                page: String(next),
                waiting: waiting ? "1" : undefined,
              })
            }
            label="Reader pages"
            page={page}
            pages={Math.ceil(load.value.count / READ_SIGN_PAGE_SIZE)}
          />
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load who has confirmed just now. Refresh the page to try
          again.
        </p>
      )}
    </section>
  );
}

function readerWords(reader: ReadSignReaderPublic): string {
  if (reader.confirmed_at) {
    return `${reader.signer_name}, ${grenadaTime(reader.confirmed_at)}`;
  }
  return reader.opened_at
    ? `Opened ${grenadaTime(reader.opened_at)}, not confirmed`
    : "Not opened yet";
}

function Readers({
  count,
  readers,
  waiting,
}: {
  count: number;
  readers: ReadSignReaderPublic[];
  waiting: boolean;
}) {
  if (readers.length === 0) {
    return count > 0 ? null : (
      <p className="text-muted-foreground">
        {waiting
          ? "Everybody you can see has confirmed it."
          : "Nobody you can see has to read it."}
      </p>
    );
  }
  return (
    <ul className="divide-border divide-y rounded-lg border">
      {readers.map((reader) => (
        <li
          className="flex flex-wrap items-center justify-between gap-2 px-4 py-3 text-sm"
          key={reader.user_id}
        >
          <div className="min-w-0">
            <p className="font-medium break-words">{reader.name}</p>
            <p className="text-muted-foreground">
              {reader.department_name} · {readerWords(reader)}
            </p>
          </div>
          <Badge
            variant={reader.confirmed_at ? "solid-success" : "solid-warning"}
          >
            {reader.confirmed_at ? "Confirmed" : "Waiting"}
          </Badge>
        </li>
      ))}
    </ul>
  );
}

async function NewVersion({
  accessToken,
  document,
  organisationId,
  orgSlug,
}: {
  accessToken: string;
  document: ReadSignDocumentPublic;
  organisationId: string;
  orgSlug: string;
}) {
  // The list says whom the person may ask.
  const load = await loadReadSignDocuments(accessToken, organisationId);
  if (!(load.ok && load.value.can_publish)) {
    return null;
  }
  return (
    <details>
      <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline underline-offset-4">
        Put out a new version
      </summary>
      <div className="pt-3">
        <PublishReadSign
          audience={{
            departments: document.departments.map((item) => item.id),
            everyone: document.everyone,
          }}
          canAskEveryone={load.value.can_publish_to_everyone}
          departments={load.value.departments}
          documentId={document.id}
          orgSlug={orgSlug}
          today={grenadaToday()}
        />
      </div>
    </details>
  );
}
