"use server";

import type { ConfirmProofLookup } from "@/lib/account-api-client";
import { confirmProofNeeds } from "@/lib/account-api-client";
import { getSession } from "@/lib/session";

/**
 * What "Confirm it's you" asks this person for before a download (the same
 * check deleting the account uses). `signed-out` when the sign-in has ended, null
 * when the lookup fails; the page then says which, and makes no file.
 */
export async function exportProofAction(): Promise<ConfirmProofLookup> {
  const session = await getSession();
  if (!session) return "signed-out";
  return confirmProofNeeds(session.accessToken, "account-export-proof");
}
