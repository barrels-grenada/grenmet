"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requestStaffAccess } from "@/lib/account-user-api";
import { ACCOUNT_FIELD, accountRefusal } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

/**
 * A staff-access request for the signed-in person. A failure is reported and
 * the page shows the request as not yet sent; the typed-nothing form has no
 * fields to keep. A press on another account's page sends nothing: the page is then
 * drawn again for the signed-in one.
 */
export async function requestStaffAccessAction(
  formData: FormData
): Promise<void> {
  const session = await getSession();
  if (!session) redirect("/signin?returnTo=%2Fprofile");
  if (!accountRefusal(formData.get(ACCOUNT_FIELD), session.userId)) {
    try {
      await requestStaffAccess(session.accessToken);
    } catch (error) {
      reportError(error, "account-staff-access");
    }
  }
  revalidatePath("/profile");
}
