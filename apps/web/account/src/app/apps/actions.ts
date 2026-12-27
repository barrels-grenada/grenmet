"use server";

import { isAuthApiError } from "@barrelsgd/auth";
import { readSessionCookie } from "@barrelsgd/auth/server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { joinAccountApp, leaveAccountApp } from "@/lib/account-apps";
import { getAuthConfig } from "@/lib/auth-config";
import {
  ACCOUNT_FIELD,
  accountRefusal,
  OTHER_ACCOUNT,
} from "@/lib/page-account";
import { reportError } from "@/lib/report-error";
import { getSession } from "@/lib/session";

const APP_KEY = /^[a-z][a-z0-9-]{1,30}$/u;

/** Fixed codes the page maps to text, so no message is reflected from a URL. */
type Notice = "joined" | "requested" | "left" | "left-still" | "failed";

async function change(
  formData: FormData,
  run: (app: string, token: string) => Promise<Notice>
): Promise<never> {
  const app = String(formData.get("app") ?? "");
  const token = await readSessionCookie(getAuthConfig());
  if (!(token && APP_KEY.test(app))) redirect("/apps");
  const session = await getSession();
  if (!session) redirect("/signin?sign_in=expired&returnTo=%2Fapps");
  if (accountRefusal(formData.get(ACCOUNT_FIELD), session.userId)) {
    redirect(`/apps?notice=${OTHER_ACCOUNT}`);
  }
  let notice: Notice;
  try {
    notice = await run(app, token);
  } catch (error) {
    if (!isAuthApiError(error)) throw error;
    if (error.status === 401) {
      redirect("/signin?sign_in=expired&returnTo=%2Fapps");
    }
    reportError(error, "account-apps");
    notice = "failed";
  }
  revalidatePath("/apps");
  redirect(`/apps?notice=${notice}`);
}

export async function joinAppFromAccount(formData: FormData): Promise<never> {
  return await change(formData, async (app, token) => {
    const result = await joinAccountApp(app, token);
    return result.pending ? "requested" : "joined";
  });
}

export async function leaveAppFromAccount(formData: FormData): Promise<never> {
  return await change(formData, async (app, token) => {
    const result = await leaveAccountApp(app, token);
    return result.still_has_access ? "left-still" : "left";
  });
}
