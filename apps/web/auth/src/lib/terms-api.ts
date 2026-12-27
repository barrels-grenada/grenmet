import "server-only";
import type { TermsAccept } from "@barrelsgd/api-client";
import {
  authAcceptMyTermsResponseSchema,
  authGetMyTermsResponseSchema,
} from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import type { Route } from "next";
import { getAuthConfig } from "./auth-config";
import { reportError } from "./report-error";
import { returnForAccount } from "./return-for-account";
import { exchangeSessionForAccessToken, isAuthApiError } from "./session";
import { signInPath } from "./sign-in-links";

export const AGREE_PATH = "/agree";

/**
 * The "Agree" screen, when the signed-in account has not agreed to the current Terms
 * and Privacy Notice (a new version, or an account made before they were recorded);
 * null when it has. A failed lookup also gives null: a sign-in must never fail
 * because this check could not run, and the next sign-in asks again (#3419).
 */
export async function agreeDestination(
  accessToken: string,
  returnTo: Route | null
): Promise<Route | null> {
  try {
    const status = await authApiFetch(
      getAuthConfig(),
      "/auth/users/me/terms",
      authGetMyTermsResponseSchema,
      { accessToken, method: "GET" }
    );
    return status.needs_acceptance
      ? signInPath(AGREE_PATH, { returnTo })
      : null;
  } catch (error) {
    if (!isAuthApiError(error) || error.status >= 500) {
      reportError(error, "auth-terms-status");
    }
    return null;
  }
}

/**
 * As `agreeDestination`, from the session cookie's token. With `namesAccount` the
 * return address carries the id of the account that has to agree.
 */
export async function agreeDestinationForSession(
  sessionToken: string,
  returnTo: Route | null,
  { namesAccount = false }: { namesAccount?: boolean } = {}
): Promise<Route | null> {
  try {
    const { access_token, user } =
      await exchangeSessionForAccessToken(sessionToken);
    return await agreeDestination(
      access_token,
      namesAccount ? returnForAccount(returnTo, user.id) : returnTo
    );
  } catch {
    return null;
  }
}

/**
 * Record agreement to the versions the API says are current now (read just before
 * posting, never from this build). A 409 means they changed in between.
 */
export async function acceptTerms(accessToken: string) {
  const current = await authApiFetch(
    getAuthConfig(),
    "/auth/users/me/terms",
    authGetMyTermsResponseSchema,
    { accessToken, method: "GET" }
  );
  const body: TermsAccept = {
    privacy_version: current.privacy_version,
    terms_version: current.terms_version,
  };
  return authApiFetch(
    getAuthConfig(),
    "/auth/users/me/terms",
    authAcceptMyTermsResponseSchema,
    { accessToken, body, method: "POST" }
  );
}
