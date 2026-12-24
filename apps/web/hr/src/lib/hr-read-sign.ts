import "server-only";
import type {
  BodyHrCreateReadSignDocument,
  BodyHrCreateReadSignVersion,
  MyReadSignList,
  MyReadSignPublic,
  ReadSignConfirmationList,
  ReadSignDocumentList,
  ReadSignDocumentPublic,
  ReadSignReaderList,
  ReadSignRemindersPublic,
} from "@barrelsgd/api-client";
import {
  hrConfirmMyReadSignDocument,
  hrConfirmMyReadSignDocumentStatus200Schema,
  hrCreateReadSignDocument,
  hrCreateReadSignDocumentStatus201Schema,
  hrCreateReadSignReminders,
  hrCreateReadSignRemindersStatus200Schema,
  hrCreateReadSignVersion,
  hrGetMyReadSignDocuments,
  hrGetMyReadSignDocumentsStatus200Schema,
  hrGetReadSignConfirmations,
  hrGetReadSignConfirmationsStatus200Schema,
  hrGetReadSignDocument,
  hrGetReadSignDocumentStatus200Schema,
  hrGetReadSignDocuments,
  hrGetReadSignDocumentsStatus200Schema,
  hrGetReadSignReaders,
  hrGetReadSignReadersStatus200Schema,
  hrWithdrawReadSignDocument,
  hrWithdrawReadSignDocumentStatus200Schema,
} from "@barrelsgd/api-client";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";

export const READ_SIGN_PAGE_SIZE = 20;
/** Long enough for a file on a slow line, short enough to end. */
const UPLOAD_TIMEOUT_MS = 60_000;

/** What the person must read and confirm (`GET /hr/me/read-sign`). */
export function loadMyReadSign(
  accessToken: string,
  organisationId: string,
  page = 1
): Promise<HrLoad<MyReadSignList>> {
  const query = {
    organisation_id: organisationId,
    page,
    size: READ_SIGN_PAGE_SIZE,
  };
  return loadHr("hr-my-read-sign", accessToken, async (client) =>
    hrGetMyReadSignDocumentsStatus200Schema.parse(
      await hrGetMyReadSignDocuments({ client, query }).unwrap()
    )
  );
}

/** Documents put out in the caller's scope (`GET /hr/read-sign-documents`). */
export function loadReadSignDocuments(
  accessToken: string,
  organisationId: string,
  options: { page?: number; withdrawn?: boolean } = {}
): Promise<HrLoad<ReadSignDocumentList>> {
  const query = {
    include_withdrawn: options.withdrawn ?? false,
    organisation_id: organisationId,
    page: options.page ?? 1,
    size: READ_SIGN_PAGE_SIZE,
  };
  return loadHr("hr-read-sign-documents", accessToken, async (client) =>
    hrGetReadSignDocumentsStatus200Schema.parse(
      await hrGetReadSignDocuments({ client, query }).unwrap()
    )
  );
}

/** One document in the caller's scope (`GET /hr/read-sign-documents/{id}`). */
export function loadReadSignDocument(
  accessToken: string,
  documentId: string
): Promise<HrLoad<ReadSignDocumentPublic>> {
  const path = { document_id: documentId };
  return loadHr("hr-read-sign-document", accessToken, async (client) =>
    hrGetReadSignDocumentStatus200Schema.parse(
      await hrGetReadSignDocument({ client, path }).unwrap()
    )
  );
}

/** Who has confirmed one document (`GET /hr/read-sign-documents/{id}/readers`). */
export function loadReadSignReaders(
  accessToken: string,
  documentId: string,
  options: { page?: number; waiting?: boolean } = {}
): Promise<HrLoad<ReadSignReaderList>> {
  const path = { document_id: documentId };
  const query = {
    page: options.page ?? 1,
    size: READ_SIGN_PAGE_SIZE,
    waiting_only: options.waiting ?? false,
  };
  return loadHr("hr-read-sign-readers", accessToken, async (client) =>
    hrGetReadSignReadersStatus200Schema.parse(
      await hrGetReadSignReaders({ client, path, query }).unwrap()
    )
  );
}

/**
 * Who confirmed one version, by name, time and department at that time
 * (`GET /hr/read-sign-documents/{id}/confirmations`): the newest version, or
 * `version`.
 */
export function loadReadSignConfirmations(
  accessToken: string,
  documentId: string,
  options: { page?: number; version?: number } = {}
): Promise<HrLoad<ReadSignConfirmationList>> {
  const path = { document_id: documentId };
  const query = {
    page: options.page ?? 1,
    size: READ_SIGN_PAGE_SIZE,
    version_number: options.version || undefined,
  };
  return loadHr("hr-read-sign-confirmations", accessToken, async (client) =>
    hrGetReadSignConfirmationsStatus200Schema.parse(
      await hrGetReadSignConfirmations({ client, path, query }).unwrap()
    )
  );
}

export function confirmReadSign(
  accessToken: string,
  versionId: string
): Promise<WriteOutcome<MyReadSignPublic>> {
  const path = { version_id: versionId };
  return sendHr("hr-read-sign-confirm", accessToken, async (client) =>
    hrConfirmMyReadSignDocumentStatus200Schema.parse(
      await hrConfirmMyReadSignDocument({ client, path }).unwrap()
    )
  );
}

export function withdrawReadSign(
  accessToken: string,
  documentId: string
): Promise<WriteOutcome<ReadSignDocumentPublic>> {
  const path = { document_id: documentId };
  return sendHr("hr-read-sign-withdraw", accessToken, async (client) =>
    hrWithdrawReadSignDocumentStatus200Schema.parse(
      await hrWithdrawReadSignDocument({ client, path }).unwrap()
    )
  );
}

export function remindReadSign(
  accessToken: string,
  documentId: string
): Promise<WriteOutcome<ReadSignRemindersPublic>> {
  const path = { document_id: documentId };
  return sendHr("hr-read-sign-remind", accessToken, async (client) =>
    hrCreateReadSignRemindersStatus200Schema.parse(
      await hrCreateReadSignReminders({ client, path }).unwrap()
    )
  );
}

/**
 * Put out a document, or a new version of `documentId`. The generated client
 * sends a ready form as it is, hence the casts; the API checks the fields, the
 * file, the audience and the caller's scope.
 */
export function publishReadSign(
  accessToken: string,
  form: FormData,
  documentId?: string
): Promise<WriteOutcome<ReadSignDocumentPublic>> {
  return sendHr(
    "hr-read-sign-publish",
    accessToken,
    async (client) =>
      hrCreateReadSignDocumentStatus201Schema.parse(
        documentId
          ? await hrCreateReadSignVersion({
              body: form as unknown as BodyHrCreateReadSignVersion,
              client,
              path: { document_id: documentId },
            }).unwrap()
          : await hrCreateReadSignDocument({
              body: form as unknown as BodyHrCreateReadSignDocument,
              client,
            }).unwrap()
      ),
    UPLOAD_TIMEOUT_MS
  );
}
