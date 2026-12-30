import "server-only";

import {
  authCurrentTerms,
  authCurrentTermsResponseSchema,
} from "@barrelsgd/api-client";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "./auth-config";
import { reportError } from "./report-error";

/** The versions that go with a sign-in; empty when the API could not be asked. */
export type TermsVersions =
  | { terms_version: string; privacy_version: string }
  | Record<string, never>;

/**
 * The versions in force, read from the API when a visitor presses the sign-up button
 * (the email code request or the Google start) and sent back with it (#3419).
 *
 * Fails safe: if the API cannot be asked, this returns nothing and the sign-in goes
 * on without versions. A returning account then signs in and the Agree screen asks
 * for its agreement afterwards; no agreement is ever recorded without a version, and
 * a brand-new account is refused by the API until the versions are known.
 */
export async function currentTermsVersions(): Promise<TermsVersions> {
  try {
    const { data } = await authCurrentTerms({
      client: await requestApiClient(getAuthConfig()),
      validator: { response: authCurrentTermsResponseSchema },
    });
    return {
      privacy_version: data.privacy_version,
      terms_version: data.terms_version,
    };
  } catch (error) {
    reportError(error, "auth-terms-current");
    return {};
  }
}
