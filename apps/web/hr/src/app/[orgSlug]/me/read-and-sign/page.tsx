import type { MyReadSignPublic } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Metadata } from "next";
import { AccountForm } from "@/components/account-form";
import { ConfirmReadSign } from "@/components/confirm-read-sign";
import { DownloadNotice } from "@/components/download-notice";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import { PageLinks } from "@/components/page-links";
import { loadMyReadSign, READ_SIGN_PAGE_SIZE } from "@/lib/hr-read-sign";
import { formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { hrefWith, pickPage } from "@/lib/page-query";
import { grenadaTime, grenadaToday } from "@/lib/read-sign-format";
import { SETUP_FORM_IDLE } from "@/lib/setup-form-state";

export const metadata: Metadata = {
  title: "Read and sign",
};

export const dynamic = "force-dynamic";

interface ReadAndSignProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ download?: QueryValue; page?: QueryValue }>;
}

/** Documents the person must read and confirm, at `/<orgSlug>/me/read-and-sign`. */
export default async function MyReadAndSignPage({
  params,
  searchParams,
}: ReadAndSignProps) {
  const { orgSlug } = await params;
  const query = await searchParams;
  const page = pickPage(query.page);
  const gate = await openMyScreen(orgSlug, "me/read-and-sign");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const load = await loadMyReadSign(accessToken, organisation.id, page);
  const path = `/${organisation.slug}/me/read-and-sign`;

  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="Read and sign"
      >
        <p className="text-muted-foreground text-sm">
          Open each document, read it, then confirm it here. HR and your manager
          can see when you first opened it.
        </p>
      </MyScreenHeader>
      <DownloadNotice reason={query.download} />
      {load.ok ? (
        <>
          {load.value.waiting === 0 ? (
            <p>
              {load.value.count === 0
                ? "There is nothing for you to read and sign."
                : "You have confirmed everything."}
            </p>
          ) : null}
          <ul className="space-y-4">
            {load.value.data.map((item) => (
              <li key={item.version_id}>
                <Document
                  item={item}
                  orgSlug={organisation.slug}
                  today={grenadaToday()}
                />
              </li>
            ))}
          </ul>
          <PageLinks
            hrefFor={(next) => hrefWith(path, { page: String(next) })}
            label="Document pages"
            page={page}
            pages={Math.ceil(load.value.count / READ_SIGN_PAGE_SIZE)}
          />
        </>
      ) : (
        <p className="text-muted-foreground" role="alert">
          We could not load your documents just now. Refresh the page to try
          again.
        </p>
      )}
    </OrganisationPage>
  );
}

function Document({
  item,
  orgSlug,
  today,
}: {
  item: MyReadSignPublic;
  orgSlug: string;
  today: string;
}) {
  const late = !item.confirmed_at && item.due_on < today;
  return (
    <article className="space-y-3 rounded-lg border p-4">
      <header className="space-y-1">
        <div className="flex flex-wrap items-center gap-2">
          <h2 className="min-w-0 font-semibold break-words">{item.title}</h2>
          {item.confirmed_at ? (
            <Badge variant="solid-success">Confirmed</Badge>
          ) : null}
          {late ? <Badge variant="solid-error">Late</Badge> : null}
        </div>
        <p className="text-muted-foreground text-sm">
          Version {item.version_number}
          {item.confirmed_at
            ? null
            : ` · confirm by ${formatRecordDate(item.due_on)}`}
        </p>
        {item.change_note ? (
          <p className="text-sm break-words whitespace-pre-line">
            {item.change_note}
          </p>
        ) : null}
      </header>
      {/* A form that looks like a link: opening is recorded, so it names its person. */}
      <AccountForm
        action={`/${orgSlug}/me/read-and-sign/${item.version_id}/download`}
        method="post"
        state={SETUP_FORM_IDLE}
      >
        <button
          className="inline-flex min-h-11 cursor-pointer items-center text-left text-sm font-medium underline underline-offset-4"
          type="submit"
        >
          Open the document
          <span className="sr-only">: {item.title}</span>
        </button>
      </AccountForm>
      {item.confirmed_at ? (
        <p className="text-muted-foreground text-sm">
          Confirmed by {item.signer_name} on {grenadaTime(item.confirmed_at)}
        </p>
      ) : (
        <ConfirmReadSign
          orgSlug={orgSlug}
          title={item.title}
          versionId={item.version_id}
        />
      )}
    </article>
  );
}
