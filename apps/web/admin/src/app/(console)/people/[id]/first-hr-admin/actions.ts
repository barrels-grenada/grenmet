"use server";
import { isAuthApiError } from "@barrelsgd/auth";
import type { Route } from "next";
import { redirect } from "next/navigation";
import { appointFirstHrAdmin } from "@/lib/roles-api";
import { isUuid } from "@/lib/roles-form";
import { requireGate } from "@/lib/staff-gate";
import { parseStepUpCode, stepUpRequired } from "@/lib/step-up";
import { verifyStepUp } from "@/lib/step-up-api";

export async function appoint(id: string, form: FormData): Promise<void> {
  if (!isUuid(id)) redirect("/people");
  const path = `/people/${id}/first-hr-admin`;
  const gate = await requireGate(path);
  if (gate.status !== "staff" || !gate.isSuperuser || gate.userId === id)
    redirect("/people");
  const org = form.get("org");
  if (
    typeof org !== "string" ||
    !org ||
    org.length > 100 ||
    org === "." ||
    org === ".."
  )
    redirect(path as Route);
  function back(notice: string): never {
    redirect(
      `${path}?notice=${notice}&org=${encodeURIComponent(String(org))}` as Route
    );
  }
  const code = parseStepUpCode(form);
  if (!code) return back("code");
  try {
    await verifyStepUp(gate.accessToken, { code });
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    return back(error.status === 400 ? "code" : "proof");
  }
  try {
    await appointFirstHrAdmin(gate.accessToken, org, id);
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (stepUpRequired(error)) return back("code");
    if (error.code === "hr_admin_exists") return back("taken");
    if (error.code === "email_verification_required") return back("verify");
    return back("failed");
  }
  back("appointed");
}
