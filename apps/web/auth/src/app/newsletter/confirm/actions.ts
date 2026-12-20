"use server";

import type { NewsletterConfirm } from "@barrelsgd/api-client";
import { newsletterConfirmedSchema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { redirect } from "next/navigation";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";
import { isAuthApiError } from "@/lib/session";

/**
 * The "Confirm subscription" button (#3976). Only this POST subscribes: opening
 * the link changes nothing, so a mail scanner cannot confirm for anyone. It opens
 * no session and makes no account.
 */
export async function confirmNewsletterAction(
  formData: FormData
): Promise<never> {
  const value = formData.get("token");
  const token = typeof value === "string" ? value.trim() : "";
  if (!token) redirect("/newsletter/confirm");
  const body: NewsletterConfirm = { token };
  let email: string;
  try {
    const result = await authApiFetch(
      getAuthConfig(),
      "/auth/newsletter/confirm",
      newsletterConfirmedSchema,
      { body, method: "POST" }
    );
    email = result.email;
  } catch (error) {
    if (!isAuthApiError(error) || error.status >= 500) {
      // Never the token or the address: only the failure.
      reportError(error, "auth-newsletter-confirm");
      redirect(
        `/newsletter/confirm?${new URLSearchParams({ error: "failed", token })}`
      );
    }
    redirect("/newsletter/confirm");
  }
  redirect(`/newsletter/confirm/done?${new URLSearchParams({ email })}`);
}
