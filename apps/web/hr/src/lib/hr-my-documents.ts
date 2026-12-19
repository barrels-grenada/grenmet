import "server-only";
import type { EmployeeDocumentListPublic } from "@barrelsgd/api-client";
import { hrGetDocumentsStatus200Schema } from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type MyDocumentsLoad =
  | { ok: true; list: EmployeeDocumentListPublic }
  /** The API refused the read. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  /** Any other failure. Never shown as an empty list. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own documents in one organisation
 * (`GET /hr/documents`, own records by default). The caller must have
 * validated `organisationId` with `resolveOrganisationAccess`.
 */
export async function loadMyDocuments(
  accessToken: string,
  organisationId: string
): Promise<MyDocumentsLoad> {
  try {
    const list = await authApiFetch(
      getAuthConfig(),
      `/hr/documents?${new URLSearchParams({ organisation_id: organisationId, size: "50" })}`,
      {
        parse: (payload: unknown) =>
          hrGetDocumentsStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, list };
  } catch (error) {
    if (isAuthApiError(error) && error.status === 403) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-my-documents");
    return { ok: false, reason: "unavailable" };
  }
}
