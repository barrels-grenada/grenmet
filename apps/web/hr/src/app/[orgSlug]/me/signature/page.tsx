import type { SignedDocumentList } from "@barrelsgd/api-client";
import type { Metadata, Route } from "next";
import Image from "next/image";
import Link from "next/link";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { OrganisationPage } from "@/components/organisation-page";
import {
  DeleteSignatureForm,
  SaveSignatureForm,
} from "@/components/signature-forms";
import { grenadaTime } from "@/lib/approval-time";
import type { HrLoad } from "@/lib/hr-load";
import {
  loadMySignature,
  loadMySignedDocuments,
  SIGNED_PAGE,
} from "@/lib/hr-my-signature";
import { codeLabel } from "@/lib/my-record-format";

export const metadata: Metadata = { title: "My signature" };

export const dynamic = "force-dynamic";

const LINK_CLASS =
  "inline-flex min-h-11 items-center font-medium underline underline-offset-4";
const PAGE_NUMBER = /^[1-9]\d{0,3}$/u;

interface SignatureProps {
  params: Promise<{ orgSlug: string }>;
  searchParams: Promise<{ page?: string | string[] }>;
}

/**
 * The person's own saved signature and the forms they signed, at
 * `/<orgSlug>/me/signature`. A signature is used only when they sign a form with it.
 */
export default async function SignaturePage({
  params,
  searchParams,
}: SignatureProps) {
  const { orgSlug } = await params;
  const gate = await openMyScreen(orgSlug, "me/signature");
  if (!gate.ready) {
    return gate.page;
  }
  const { accessToken, organisation, organisations } = gate;
  const asked = (await searchParams).page;
  const page =
    typeof asked === "string" && PAGE_NUMBER.test(asked) ? Number(asked) : 1;
  const [signature, documents] = await Promise.all([
    loadMySignature(accessToken),
    loadMySignedDocuments(accessToken, page),
  ]);
  const saved = signature.ok ? signature.signature : null;
  return (
    <OrganisationPage account={gate.account}>
      <MyScreenHeader
        count={organisations.length}
        organisationName={organisation.name}
        title="My signature"
      />
      <p className="max-w-xl text-sm">
        Your signature goes on a form only when you sign that form. A new one,
        or deleting it, changes nothing on forms you signed before.
      </p>
      {signature.ok ? null : (
        <p role="alert">
          We could not load your saved signature just now. Refresh the page to
          try again.
        </p>
      )}
      {saved ? (
        <section aria-label="Saved signature" className="space-y-2">
          <h2 className="text-lg font-semibold">Saved signature</h2>
          <Image
            alt="Your saved signature"
            className="rounded-md border bg-white object-contain"
            height={90}
            src={saved.image_data_url}
            unoptimized
            width={240}
          />
        </section>
      ) : null}
      <DeleteSignatureForm
        orgSlug={organisation.slug}
        version={saved?.version ?? null}
      />
      <section aria-label="New signature" className="space-y-3">
        <h2 className="text-lg font-semibold">
          {saved ? "Replace it" : "Save your signature"}
        </h2>
        <SaveSignatureForm
          deleted={signature.ok && !saved}
          orgSlug={organisation.slug}
          version={saved?.version ?? null}
        />
      </section>
      <SignedForms load={documents} orgSlug={organisation.slug} page={page} />
    </OrganisationPage>
  );
}

function SignedForms({
  load,
  orgSlug,
  page,
}: {
  load: HrLoad<SignedDocumentList>;
  orgSlug: string;
  page: number;
}) {
  const more = load.ok && load.value.count > page * SIGNED_PAGE;
  return (
    <section aria-label="Signed forms" className="space-y-3">
      <h2 className="text-lg font-semibold">Signed forms</h2>
      {load.ok ? null : (
        <p role="alert">
          We could not load your signed forms just now. Refresh the page to try
          again.
        </p>
      )}
      {load.ok && load.value.data.length === 0 ? (
        <p className="text-muted-foreground">
          {page > 1
            ? "There is nothing on this page."
            : "Forms you sign appear here."}
        </p>
      ) : null}
      {load.ok && load.value.data.length > 0 ? (
        <ul
          aria-label="Signed forms"
          className="divide-border divide-y rounded-lg border"
        >
          {load.value.data.map((document) => {
            const name = codeLabel(document.entity_type);
            const when = grenadaTime(document.signed_at);
            return (
              <li
                className="flex flex-col gap-1 px-4 py-3 text-sm sm:flex-row sm:items-center sm:justify-between"
                key={document.id}
              >
                <div className="space-y-0.5">
                  <p className="font-medium">{name}</p>
                  <p className="text-muted-foreground">
                    Signed by {document.signer_name}, {when}
                    {(document.revision ?? 1) > 1
                      ? `, version ${document.revision}`
                      : ""}
                  </p>
                </div>
                <a
                  aria-label={`Download ${name}, ${when}`}
                  className={LINK_CLASS}
                  href={`/${orgSlug}/me/signed-documents/${document.id}/pdf`}
                >
                  Download
                </a>
              </li>
            );
          })}
        </ul>
      ) : null}
      {page > 1 || more ? (
        <nav aria-label="Pages of signed forms" className="flex gap-4">
          {page > 1 ? (
            <Link
              className={LINK_CLASS}
              href={`/${orgSlug}/me/signature?page=${page - 1}` as Route}
            >
              Newer
            </Link>
          ) : null}
          {more ? (
            <Link
              className={LINK_CLASS}
              href={`/${orgSlug}/me/signature?page=${page + 1}` as Route}
            >
              Older
            </Link>
          ) : null}
        </nav>
      ) : null}
    </section>
  );
}
