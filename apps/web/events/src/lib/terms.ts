import "server-only";

import { authCurrentTermsResponseSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { authConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * The versions in force, read from the API when the person asks for a code and sent
 * back with the request, as auth.barrels.gd does (#3419, #3444). The versions never
 * live in this app. Fails safe: when the API cannot be asked this gives nothing, the
 * sign-in goes on, and the account is asked to agree at its first hub sign-in.
 */
export async function currentTermsVersions(): Promise<
  { terms_version: string; privacy_version: string } | Record<string, never>
> {
  try {
    const { terms_version, privacy_version } = await authApiFetch(
      authConfig,
      "/auth/terms/current",
      authCurrentTermsResponseSchema,
      { method: "GET" }
    );
    return { privacy_version, terms_version };
  } catch (error) {
    reportError(error, "events-terms-current");
    return {};
  }
}
