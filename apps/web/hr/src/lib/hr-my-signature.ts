import "server-only";
import type {
  SignaturePublic,
  SignedDocumentList,
} from "@barrelsgd/api-client";
import {
  hrDeleteMySignature,
  hrGetMySignatureStatus200Schema,
  hrGetMySignedDocuments,
  hrGetMySignedDocumentsStatus200Schema,
  hrSaveMySignature,
  hrSaveMySignatureStatus200Schema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import type { HrLoad } from "@/lib/hr-load";
import { loadHr } from "@/lib/hr-load";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { sendHr } from "@/lib/hr-setup-write";
import { reportError } from "@/lib/report-error";

export type SignatureLoad =
  /** `signature` is null when the person has not saved one yet. Expected, not reported. */
  | { ok: true; signature: SignaturePublic | null }
  /** Any failure. Reported without the image. */
  | { ok: false; reason: "unavailable" };

/**
 * The signed-in person's own saved signature (`GET /hr/signature/me`). The API
 * returns only the caller's signature and takes no user ID. Signing a form
 * sends this signature's `version`: that is the person's consent, and the API
 * refuses it if the signature changed after the page showed it.
 */
export async function loadMySignature(
  accessToken: string
): Promise<SignatureLoad> {
  try {
    const signature = await authApiFetch(
      getAuthConfig(),
      "/hr/signature/me",
      {
        parse: (payload: unknown) =>
          hrGetMySignatureStatus200Schema.parse(payload),
      },
      { accessToken }
    );
    return { ok: true, signature };
  } catch (error) {
    // Only the failure goes to Sentry; the signature image never does.
    reportError(error, "hr-my-signature");
    return { ok: false, reason: "unavailable" };
  }
}

/** Save or replace the person's own signature (`PUT /hr/signature/me`). Signed forms keep theirs. */
export function saveMySignature(
  accessToken: string,
  imageDataUrl: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-my-signature-save", accessToken, async (client) => {
    hrSaveMySignatureStatus200Schema.parse(
      await hrSaveMySignature({
        body: { image_data_url: imageDataUrl },
        client,
      }).unwrap()
    );
    return null;
  });
}

/** Delete the person's own saved signature (`DELETE /hr/signature/me`). */
export function deleteMySignature(
  accessToken: string
): Promise<WriteOutcome<null>> {
  return sendHr("hr-my-signature-delete", accessToken, async (client) => {
    await hrDeleteMySignature({ client }).unwrap();
    return null;
  });
}

export const SIGNED_PAGE = 20;

/** Forms the person signed, or that concern them (`GET /hr/signed-documents/me`), newest first. */
export function loadMySignedDocuments(
  accessToken: string,
  page: number
): Promise<HrLoad<SignedDocumentList>> {
  return loadHr("hr-my-signed-documents", accessToken, async (client) =>
    hrGetMySignedDocumentsStatus200Schema.parse(
      await hrGetMySignedDocuments({
        client,
        query: { page, size: SIGNED_PAGE },
      }).unwrap()
    )
  );
}
