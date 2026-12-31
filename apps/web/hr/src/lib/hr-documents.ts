import "server-only";
import type {
  BodyHrUploadDocument,
  DocumentCategory,
  DocumentEmployeeListPublic,
  EmployeeDocumentListPublic,
  EmployeeDocumentPublic,
  EmployeeDocumentUpdate,
} from "@barrelsgd/api-client";
import {
  hrArchiveDocument,
  hrArchiveDocumentStatus200Schema,
  hrGetDocument,
  hrGetDocumentEmployees,
  hrGetDocumentEmployeesStatus200Schema,
  hrGetDocumentStatus200Schema,
  hrGetDocuments,
  hrGetDocumentsStatus200Schema,
  hrPatchDocument,
  hrPatchDocumentStatus200Schema,
  hrUploadDocument,
  hrUploadDocumentStatus201Schema,
} from "@barrelsgd/api-client";
import { DOCUMENT_PAGE_SIZE } from "@/lib/document-shared";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

/** Up to 8 MB goes through the Worker and the API to storage. */
const UPLOAD_TIMEOUT_MS = 60_000;

export interface DocumentQuery {
  archived: boolean;
  category?: DocumentCategory;
  organisationId: string;
  page: number;
  /** Whose documents; the caller's own without it. */
  userId?: string;
}

/**
 * One page of a person's documents in one organisation. The caller must have
 * validated `organisationId` with `resolveOrganisationAccess`; the API decides
 * whose documents and which kinds the person may see.
 */
export function loadDocuments(
  accessToken: string,
  { archived, category, organisationId, page, userId }: DocumentQuery
): Promise<HrLoad<EmployeeDocumentListPublic>> {
  return loadHr("hr-documents", accessToken, async (client) =>
    hrGetDocumentsStatus200Schema.parse(
      await hrGetDocuments({
        client,
        query: {
          category,
          include_archived: archived,
          organisation_id: organisationId,
          page,
          size: DOCUMENT_PAGE_SIZE,
          user_id: userId,
        },
      }).unwrap()
    )
  );
}

export function loadDocument(
  accessToken: string,
  documentId: string
): Promise<HrLoad<EmployeeDocumentPublic>> {
  return loadHr("hr-document", accessToken, async (client) =>
    hrGetDocumentStatus200Schema.parse(
      await hrGetDocument({
        client,
        path: { document_id: documentId },
      }).unwrap()
    )
  );
}

/** The people whose documents the caller may see, by name. */
export function loadDocumentPeople(
  accessToken: string,
  organisationId: string,
  search: string,
  page: number,
  size = DOCUMENT_PAGE_SIZE
): Promise<HrLoad<DocumentEmployeeListPublic>> {
  return loadHr("hr-document-people", accessToken, async (client) =>
    hrGetDocumentEmployeesStatus200Schema.parse(
      await hrGetDocumentEmployees({
        client,
        query: {
          organisation_id: organisationId,
          page,
          search,
          size,
        },
      }).unwrap()
    )
  );
}

/** The generated client sends a ready form as it is, hence the cast. */
export function uploadDocument(
  accessToken: string,
  form: FormData
): Promise<WriteOutcome<EmployeeDocumentPublic>> {
  return sendHr(
    "hr-document-upload",
    accessToken,
    async (client) =>
      hrUploadDocumentStatus201Schema.parse(
        await hrUploadDocument({
          body: form as unknown as BodyHrUploadDocument,
          client,
        }).unwrap()
      ),
    UPLOAD_TIMEOUT_MS
  );
}

export function updateDocument(
  accessToken: string,
  documentId: string,
  body: EmployeeDocumentUpdate
): Promise<WriteOutcome<EmployeeDocumentPublic>> {
  return sendHr("hr-document-update", accessToken, async (client) =>
    hrPatchDocumentStatus200Schema.parse(
      await hrPatchDocument({
        body,
        client,
        path: { document_id: documentId },
      }).unwrap()
    )
  );
}

export function archiveDocument(
  accessToken: string,
  documentId: string
): Promise<WriteOutcome<EmployeeDocumentPublic>> {
  return sendHr("hr-document-archive", accessToken, async (client) =>
    hrArchiveDocumentStatus200Schema.parse(
      await hrArchiveDocument({
        client,
        path: { document_id: documentId },
      }).unwrap()
    )
  );
}

/** The most people the API gives in one answer. */
const EVERYBODY = 1000;

/**
 * The name of one person whose documents the caller may see, or null for somebody
 * who has left (no employment any more) or when it could not be read. The API has no
 * read for one person, so this looks in the whole list.
 */
export async function findDocumentPerson(
  accessToken: string,
  organisationId: string,
  userId: string
): Promise<string | null> {
  const load = await loadDocumentPeople(
    accessToken,
    organisationId,
    "",
    1,
    EVERYBODY
  );
  return load.ok
    ? (load.value.data.find((item) => item.user_id === userId)?.name ?? null)
    : null;
}
