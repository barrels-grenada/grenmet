import "server-only";
import { authGetDeletionTerms, ResponseError } from "@barrelsgd/api-client";
import { accountApiClient } from "@/lib/account-api-client";
import { reportError } from "@/lib/report-error";

/**
 * How many days a deleted account can still be restored (#5140), or 0 when deleting
 * wipes it at once. An API from before this answers 404: it wipes at once. When the
 * lookup fails the page keeps to the stricter words, that it cannot be undone.
 */
export async function restoreDays(accessToken: string): Promise<number> {
  try {
    const terms = await authGetDeletionTerms({
      client: accountApiClient(accessToken),
    }).unwrap();
    return terms.restore_days;
  } catch (caught) {
    if (!(caught instanceof ResponseError && caught.status === 404)) {
      reportError(caught, "account-deletion-terms");
    }
    return 0;
  }
}
