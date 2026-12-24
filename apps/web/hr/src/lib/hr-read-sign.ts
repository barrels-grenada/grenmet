import "server-only";
import type {
  MyReadSignList,
  MyReadSignPublic,
  ReadSignConfirmationList,
  ReadSignDocumentList,
  ReadSignDocumentPublic,
  ReadSignReaderList,
  ReadSignRemindersPublic,
} from "@barrelsgd/api-client";
import {
  hrConfirmMyReadSignDocumentStatus200Schema,
  hrCreateReadSignDocumentStatus201Schema,
  hrCreateReadSignRemindersStatus200Schema,
  hrGetMyReadSignDocumentsStatus200Schema,
  hrGetReadSignConfirmationsStatus200Schema,
  hrGetReadSignDocumentStatus200Schema,
  hrGetReadSignDocumentsStatus200Schema,
  hrGetReadSignReadersStatus200Schema,
  hrWithdrawReadSignDocumentStatus200Schema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { HrLoad } from "@/lib/hr-load";
import { readHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { runWrite } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export const READ_SIGN_PAGE_SIZE = 20;
/** Long enough for a file on a slow line, short enough to end. */
const UPLOAD_TIMEOUT_MS = 60_000;
const REFUSED = new Set([400, 403, 404, 409]);

/** What the person must read and confirm (`GET /hr/me/read-sign`). */
export function loadMyReadSign(
  accessToken: string,
  organisationId: string,
  page = 1
): Promise<HrLoad<MyReadSignList>> {
  return readHr(
    "hr-my-read-sign",
    "/hr/me/read-sign",
    {
      organisation_id: organisationId,
      page: String(page),
      size: String(READ_SIGN_PAGE_SIZE),
    },
    (payload) => hrGetMyReadSignDocumentsStatus200Schema.parse(payload),
    accessToken
  );
}

/** Documents put out in the caller's scope (`GET /hr/read-sign-documents`). */
export function loadReadSignDocuments(
  accessToken: string,
  organisationId: string,
  options: { page?: number; withdrawn?: boolean } = {}
): Promise<HrLoad<ReadSignDocumentList>> {
  return readHr(
    "hr-read-sign-documents",
    "/hr/read-sign-documents",
    {
      include_withdrawn: String(options.withdrawn ?? false),
      organisation_id: organisationId,
      page: String(options.page ?? 1),
      size: String(READ_SIGN_PAGE_SIZE),
    },
    (payload) => hrGetReadSignDocumentsStatus200Schema.parse(payload),
    accessToken
  );
}

/** One document in the caller's scope (`GET /hr/read-sign-documents/{id}`). */
export function loadReadSignDocument(
  accessToken: string,
  documentId: string
): Promise<HrLoad<ReadSignDocumentPublic>> {
  return readHr(
    "hr-read-sign-document",
    `/hr/read-sign-documents/${encodeURIComponent(documentId)}`,
    {},
    (payload) => hrGetReadSignDocumentStatus200Schema.parse(payload),
    accessToken
  );
}

/** Who has confirmed one document (`GET /hr/read-sign-documents/{id}/readers`). */
export function loadReadSignReaders(
  accessToken: string,
  documentId: string,
  options: { page?: number; waiting?: boolean } = {}
): Promise<HrLoad<ReadSignReaderList>> {
  return readHr(
    "hr-read-sign-readers",
    `/hr/read-sign-documents/${encodeURIComponent(documentId)}/readers`,
    {
      page: String(options.page ?? 1),
      size: String(READ_SIGN_PAGE_SIZE),
      waiting_only: String(options.waiting ?? false),
    },
    (payload) => hrGetReadSignReadersStatus200Schema.parse(payload),
    accessToken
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
  const query: Record<string, string> = {
    page: String(options.page ?? 1),
    size: String(READ_SIGN_PAGE_SIZE),
  };
  if (options.version) {
    query.version_number = String(options.version);
  }
  return readHr(
    "hr-read-sign-confirmations",
    `/hr/read-sign-documents/${encodeURIComponent(documentId)}/confirmations`,
    query,
    (payload) => hrGetReadSignConfirmationsStatus200Schema.parse(payload),
    accessToken
  );
}

function post<T>(
  scope: string,
  path: string,
  parse: (payload: unknown) => T,
  accessToken: string
): Promise<WriteOutcome<T>> {
  return runWrite(scope, () =>
    authApiFetch(
      getAuthConfig(),
      path,
      { parse },
      { accessToken, method: "POST" }
    )
  );
}

export function confirmReadSign(
  accessToken: string,
  versionId: string
): Promise<WriteOutcome<MyReadSignPublic>> {
  return post(
    "hr-read-sign-confirm",
    `/hr/me/read-sign/${encodeURIComponent(versionId)}/confirm`,
    (payload) => hrConfirmMyReadSignDocumentStatus200Schema.parse(payload),
    accessToken
  );
}

export function withdrawReadSign(
  accessToken: string,
  documentId: string
): Promise<WriteOutcome<ReadSignDocumentPublic>> {
  return post(
    "hr-read-sign-withdraw",
    `/hr/read-sign-documents/${encodeURIComponent(documentId)}/withdraw`,
    (payload) => hrWithdrawReadSignDocumentStatus200Schema.parse(payload),
    accessToken
  );
}

export function remindReadSign(
  accessToken: string,
  documentId: string
): Promise<WriteOutcome<ReadSignRemindersPublic>> {
  return post(
    "hr-read-sign-remind",
    `/hr/read-sign-documents/${encodeURIComponent(documentId)}/reminders`,
    (payload) => hrCreateReadSignRemindersStatus200Schema.parse(payload),
    accessToken
  );
}

function detailOf(body: unknown): string | null {
  const detail =
    typeof body === "object" && body !== null && "detail" in body
      ? body.detail
      : null;
  return typeof detail === "string" ? detail : null;
}

/**
 * Put out a document, or a new version of `documentId`. The body is multipart
 * (the API reads the file from it), which `authApiFetch` does not send. The
 * API checks the file, the audience and the caller's scope.
 */
export async function publishReadSign(
  accessToken: string,
  body: FormData,
  documentId?: string
): Promise<WriteOutcome<ReadSignDocumentPublic>> {
  const config = getAuthConfig();
  const path = documentId
    ? `/hr/read-sign-documents/${encodeURIComponent(documentId)}/versions`
    : "/hr/read-sign-documents";
  try {
    const response = await fetch(
      `${config.authApiBaseUrl}${config.authApiPrefix}${path}`,
      {
        body,
        cache: "no-store",
        headers: { authorization: `Bearer ${accessToken}` },
        method: "POST",
        signal: AbortSignal.timeout(UPLOAD_TIMEOUT_MS),
      }
    );
    if (response.ok) {
      return {
        ok: true,
        value: hrCreateReadSignDocumentStatus201Schema.parse(
          await response.json()
        ),
      };
    }
    if (response.status === 422) {
      return { ok: false, reason: "invalid" };
    }
    if (REFUSED.has(response.status)) {
      const detail = detailOf(await response.json().catch(() => null));
      if (detail) {
        return { ok: false, reason: "refused", message: detail };
      }
    }
    throw new Error(`Read and sign upload answered ${response.status}`);
  } catch (error) {
    reportError(error, "hr-read-sign-publish");
    return { ok: false, reason: "unavailable" };
  }
}
