"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import { reportError } from "@/lib/report-error";
import { getSafeReturnTo } from "@/lib/return-to";
import {
  exchangeSessionForAccessToken,
  isAuthApiError,
  readSessionCookie,
} from "@/lib/session";
import { signInPath } from "@/lib/sign-in-links";
import { AGREE_PATH, acceptTerms } from "@/lib/terms-api";

/** The screen again, with the notice that saving failed (typed routes cannot see the query). */
function failedPath(returnTo: Route | null): Route {
  const query = new URLSearchParams({ failed: "1" });
  if (returnTo) query.set("returnTo", returnTo);
  return `${AGREE_PATH}?${query}` as Route;
}

/**
 * "Agree" on the new-version screen (#3419). A plain form post, so it works with
 * scripts off. Success continues to `returnTo`; a 409 (the text changed while the
 * page was open) reloads the screen; any other failure goes back to it with a notice.
 */
export async function agreeAction(formData: FormData): Promise<void> {
  const raw = formData.get("returnTo");
  const returnTo = getSafeReturnTo(typeof raw === "string" ? raw : null);
  const sessionToken = await readSessionCookie();
  if (!sessionToken) redirect(signInPath("/", { returnTo }));

  try {
    const { access_token } = await exchangeSessionForAccessToken(sessionToken);
    await acceptTerms(access_token);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 401) {
      redirect(signInPath("/", { returnTo }));
    }
    if (!isAuthApiError(error) || error.status !== 409) {
      reportError(error, "auth-terms-accept");
      redirect(failedPath(returnTo));
    }
    redirect(signInPath(AGREE_PATH, { returnTo }));
  }
  redirect(returnTo ?? "/");
}
