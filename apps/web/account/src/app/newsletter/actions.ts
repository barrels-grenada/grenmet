"use server";

import { redirect } from "next/navigation";
import { setNewsletter } from "@/lib/newsletter-api";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

/** The newsletter switch on the account home: a plain form, works with scripts off. */
export async function newsletterSwitchAction(
  formData: FormData
): Promise<never> {
  const session = await requireSession("/");
  const optIn = formData.get("newsletter") === "on";
  try {
    await setNewsletter(session.accessToken, optIn);
  } catch (error) {
    reportError(error, "account-newsletter");
    redirect("/?newsletter=failed");
  }
  redirect(optIn ? "/?newsletter=on" : "/?newsletter=off");
}
