"use server";

import type { ConfirmProofLookup } from "@/lib/account-api-client";
import { confirmProofNeeds } from "@/lib/account-api-client";
import { accountRefusal } from "@/lib/page-account";
import { getSession } from "@/lib/session";

/**
 * What "Confirm it's you" asks this person for before a download (the same
 * check deleting the account uses). `signed-out` when the sign-in has ended, null
 * when the lookup fails; the page then says which, and makes no file. `refused` when the
 * page was opened for another account.
 */
export async function exportProofAction(
  account: string
): Promise<ConfirmProofLookup | { refused: string }> {
  const session = await getSession();
  if (!session) return "signed-out";
  const refused = accountRefusal(
    account,
    session.userId,
    "Nothing was downloaded"
  );
  if (refused) return { refused };
  return confirmProofNeeds(session.accessToken, "account-export-proof");
}
