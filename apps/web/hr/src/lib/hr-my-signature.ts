import "server-only";
import type { SignaturePublic } from "@barrelsgd/api-client";
import { hrGetMySignatureStatus200Schema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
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
