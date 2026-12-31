import type { ReactNode } from "react";
import {
  ArchiveDocumentForm,
  EditDocumentForm,
  UploadDocumentForm,
} from "@/components/document-forms";
import type { DocumentSearch } from "@/components/document-list";
import { DocumentList, readDocumentSearch } from "@/components/document-list";
import type { MyScreenGate } from "@/components/my-screen";
import { MyScreenHeader, openMyScreen } from "@/components/my-screen";
import { BackLink } from "@/components/setup-screen";
import { documentsPath } from "@/lib/document-shared";
import {
  findDocumentPerson,
  loadDocument,
  loadDocuments,
} from "@/lib/hr-documents";
import { isUuid } from "@/lib/page-query";

/**
 * The content of the three screens of one person's documents, for the person (`userId` null, under
 * `/me/documents`) and for HR and supervisors (under `/documents/<userId>`). The API
 * decides whose documents, which kinds and which changes; a foreign id answers like
 * a missing one. Each page opens the gate and draws `OrganisationPage` itself.
 */
type OpenGate = Extract<MyScreenGate, { ready: true }>;

export function openDocuments(
  orgSlug: string,
  userId: string | null,
  rest = ""
) {
  return openMyScreen(orgSlug, `${documentsPath("", userId).slice(2)}${rest}`);
}

function Screen({
  children,
  gate,
  title,
}: {
  children: ReactNode;
  gate: OpenGate;
  title: string;
}) {
  return (
    <>
      <MyScreenHeader
        count={gate.organisations.length}
        organisationName={gate.organisation.name}
        title={title}
      />
      {children}
    </>
  );
}

/** Whose documents these are, in words; null when they are the person's own. */
async function nameOf(
  gate: OpenGate,
  userId: string | null
): Promise<string | null> {
  return userId && isUuid(userId)
    ? await findDocumentPerson(gate.accessToken, gate.organisation.id, userId)
    : null;
}

function NotThere() {
  return (
    <p className="text-muted-foreground">
      This document is not there, or you cannot change it.
    </p>
  );
}

export async function documentsScreen(
  gate: OpenGate,
  userId: string | null,
  search: DocumentSearch
) {
  const { accessToken, organisation } = gate;
  const filters = readDocumentSearch(search);
  const known = userId === null || isUuid(userId);
  const [load, name] = await Promise.all([
    known
      ? loadDocuments(accessToken, {
          ...filters,
          organisationId: organisation.id,
          userId: userId ?? undefined,
        })
      : ({ ok: false, reason: "not-granted" } as const),
    nameOf(gate, userId),
  ]);
  const title = userId ? `Documents of ${name ?? "a person"}` : "My documents";
  return (
    <Screen gate={gate} title={title}>
      {userId ? (
        <BackLink href={`/${organisation.slug}/documents`}>
          Back to staff documents
        </BackLink>
      ) : null}
      <DocumentList
        filters={filters}
        load={load}
        orgSlug={organisation.slug}
        userId={userId}
      />
    </Screen>
  );
}

export async function uploadDocumentScreen(
  gate: OpenGate,
  userId: string | null
) {
  const { accessToken, organisation } = gate;
  // The list also says whether the person may add to it.
  const [load, name] = await Promise.all([
    userId === null || isUuid(userId)
      ? loadDocuments(accessToken, {
          archived: false,
          organisationId: organisation.id,
          page: 1,
          userId: userId ?? undefined,
        })
      : ({ ok: false, reason: "not-granted" } as const),
    nameOf(gate, userId),
  ]);
  return (
    <Screen
      gate={gate}
      title={
        userId
          ? `Upload a document for ${name ?? "a person"}`
          : "Upload a document"
      }
    >
      <BackLink href={documentsPath(organisation.slug, userId)}>
        Back to the documents
      </BackLink>
      {load.ok && load.value.can_upload ? (
        <UploadDocumentForm orgSlug={organisation.slug} userId={userId} />
      ) : (
        <p className="text-muted-foreground" role="alert">
          {!load.ok && load.reason === "unavailable"
            ? "We could not load this form just now. Refresh the page to try again."
            : "You cannot upload documents here."}
        </p>
      )}
    </Screen>
  );
}

export async function editDocumentScreen(
  gate: OpenGate,
  userId: string | null,
  documentId: string
) {
  const { accessToken, account, organisation } = gate;
  const load = isUuid(documentId)
    ? await loadDocument(accessToken, documentId)
    : ({ ok: false, reason: "not-granted" } as const);
  const document =
    load.ok &&
    load.value.organisation_id === organisation.id &&
    load.value.user_id === (userId ?? account) &&
    load.value.can_manage &&
    !load.value.archived_at
      ? load.value
      : null;
  let body = <NotThere />;
  if (document) {
    body = (
      <>
        <p className="max-w-xl text-sm">
          The file and the kind of document stay as they are. If one of them is
          wrong, archive this document and upload it again.
        </p>
        <EditDocumentForm
          document={document}
          orgSlug={organisation.slug}
          userId={userId}
        />
        <section aria-labelledby="archive-heading" className="space-y-3">
          <h2 className="text-lg font-semibold" id="archive-heading">
            Archive
          </h2>
          <p className="text-muted-foreground max-w-xl text-sm">
            An archived document is hidden from the list. HR keeps it and its
            file.
          </p>
          <ArchiveDocumentForm
            documentId={document.id}
            orgSlug={organisation.slug}
            userId={userId}
          />
        </section>
      </>
    );
  } else if (!load.ok && load.reason === "unavailable") {
    body = (
      <p className="text-muted-foreground" role="alert">
        We could not load this document just now. Refresh the page to try again.
      </p>
    );
  }
  return (
    <Screen gate={gate} title={document?.title ?? "Change a document"}>
      <BackLink href={documentsPath(organisation.slug, userId)}>
        Back to the documents
      </BackLink>
      {body}
    </Screen>
  );
}
