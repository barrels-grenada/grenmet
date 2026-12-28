"use server";

import { redirect } from "next/navigation";
import { setNewsletter } from "@/lib/newsletter-api";
import {
  ACCOUNT_FIELD,
  accountRefusal,
  OTHER_ACCOUNT,
} from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

/** The newsletter switch on the account home: a plain form, works with scripts off. */
export async function newsletterSwitchAction(
  formData: FormData
): Promise<never> {
  const session = await requireSession("/");
  if (accountRefusal(formData.get(ACCOUNT_FIELD), session.userId)) {
    redirect(`/?newsletter=${OTHER_ACCOUNT}`);
  }
  const optIn = formData.get("newsletter") === "on";
  try {
    await setNewsletter(session.accessToken, optIn);
  } catch (error) {
    reportError(error, "account-newsletter");
    redirect("/?newsletter=failed");
  }
  redirect(optIn ? "/?newsletter=on" : "/?newsletter=off");
}
