"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { redirect } from "next/navigation";
import {
  confirmVerificationCode,
  sendVerificationCode,
  setNewsletter,
} from "@/lib/limited-account-api";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

const SIX_DIGITS = /^\d{6}$/u;

function code(formData: FormData): string {
  const value = formData.get("code");
  return typeof value === "string" ? value.replace(/[\s-]/gu, "") : "";
}

/** Send a new verification code to the account's own address. */
export async function sendVerificationCodeAction(): Promise<never> {
  const session = await requireSession("/");
  try {
    await sendVerificationCode(session.accessToken);
  } catch (error) {
    reportError(error, "account-verify-email-send");
    redirect("/?verify=send-failed");
  }
  redirect("/?verify=sent");
}

/** Check the code. Right: the limit ends and home shows the full account. */
export async function confirmVerificationAction(
  formData: FormData
): Promise<never> {
  const session = await requireSession("/");
  const entered = code(formData);
  if (!SIX_DIGITS.test(entered)) {
    redirect("/?verify=wrong");
  }
  try {
    await confirmVerificationCode(session.accessToken, entered);
  } catch (error) {
    if (isAuthApiError(error) && error.status === 400) {
      redirect("/?verify=wrong");
    }
    reportError(error, "account-verify-email-confirm");
    redirect("/?verify=failed");
  }
  redirect("/?verify=done");
}

/**
 * The newsletter choice. The box starts unticked and nothing is sent until the
 * address confirms from its own mailbox (double opt-in).
 */
export async function newsletterAction(formData: FormData): Promise<never> {
  const session = await requireSession("/");
  const optIn = formData.get("newsletter") === "on";
  try {
    await setNewsletter(session.accessToken, optIn);
  } catch (error) {
    reportError(error, "account-newsletter");
    redirect("/?newsletter=failed");
  }
  redirect(optIn ? "/?newsletter=pending" : "/?newsletter=off");
}
