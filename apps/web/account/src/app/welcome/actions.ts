"use server";

import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/env";
import { updateMyProfile } from "@/lib/account-profile-api";
import { ONBOARDING_COOKIE, onboardingCookieOptions } from "@/lib/onboarding";
import { ACCOUNT_FIELD, accountRefusal } from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { requireSession } from "@/lib/session";

/**
 * "Skip setup" and "Finish": record on the account that the set-up is over, so
 * it holds on every device, and set the device cookie as a fallback for when the
 * save fails. Nothing blocks use: a failed save still goes home. A press on another
 * account's page records nothing.
 */
export async function finishOnboardingAction(
  formData: FormData
): Promise<void> {
  const session = await requireSession("/welcome");
  if (accountRefusal(formData.get(ACCOUNT_FIELD), session.userId))
    redirect("/");
  try {
    await updateMyProfile(session.accessToken, { onboarding_skipped: true });
  } catch (error) {
    reportError(error, "account-onboarding-skip");
  }
  const store = await cookies();
  store.set(
    ONBOARDING_COOKIE,
    "1",
    onboardingCookieOptions(env.NODE_ENV === "production")
  );
  redirect("/");
}
