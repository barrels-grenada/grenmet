"use server";

import type { Route } from "next";
import { redirect } from "next/navigation";
import {
  confirmStepUp,
  isOrganisationSlug,
  isStepUpSection,
  parseStepUpCode,
} from "@/lib/hr-step-up";
import { requirePageSession } from "@/lib/page-session";

/**
 * Confirm the sign-in with an authenticator code, then go back to the payroll
 * screen that asked, which reads again (the read is never repeated here). The
 * return path is built from a checked slug and a fixed section, never taken
 * from the form. A refusal comes back as `?step_up=<outcome>`.
 */
export async function confirmPayStepUpAction(
  orgSlug: string,
  section: string,
  data: FormData
): Promise<void> {
  if (!(isOrganisationSlug(orgSlug) && isStepUpSection(section))) {
    redirect("/");
  }
  const back = `/${orgSlug}/payroll/${section}`;
  const { refusal, session } = await requirePageSession(back, data);
  if (refusal) {
    redirect(`${back}?step_up=other-account` as Route);
  }
  const code = parseStepUpCode(data);
  const result = code
    ? await confirmStepUp(session.accessToken, code)
    : "malformed";
  redirect(
    (result === "verified" ? back : `${back}?step_up=${result}`) as Route
  );
}
