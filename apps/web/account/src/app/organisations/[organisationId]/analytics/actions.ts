"use server";

import type { Route } from "next";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { setDashboardSwitch } from "@/lib/org-analytics";
import { classifyFailure } from "@/lib/org-rewards-errors";
import { ORGANISATION_ID } from "@/lib/org-rewards-options";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";
import { signInPath } from "@/lib/sign-in-path";

/**
 * The owner's switch. A plain form post, so it works before the page hydrates
 * and with scripts off: the outcome comes back as `?switch=` on the page.
 */
export async function setDashboardSwitchAction(formData: FormData) {
  const raw = formData.get("organisation_id");
  const organisationId = typeof raw === "string" ? raw : "";
  if (!ORGANISATION_ID.test(organisationId)) redirect("/organisations");
  const here = `/organisations/${organisationId}/analytics`;
  const session = await getSession();
  if (!session) redirect(signInPath(here));
  const enabled = formData.get("enabled") === "on";
  let outcome: "failed" | "off" | "on" = enabled ? "on" : "off";
  try {
    await setDashboardSwitch(session.accessToken, organisationId, enabled);
  } catch (error) {
    if (classifyFailure(error) === "unauthorised") {
      redirect(signInPath(here, { expired: true }));
    }
    reportError(error, "org-analytics-switch");
    outcome = "failed";
  }
  revalidatePath(here);
  redirect(`${here}?switch=${outcome}` as Route);
}
