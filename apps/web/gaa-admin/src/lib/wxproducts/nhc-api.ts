import { browserSessionSchema } from "@barrelsgd/api-client";
import type { SessionUserPublic } from "@barrelsgd/auth";
import type { z } from "zod";
import { BACKGROUND_READ } from "@/lib/background-request";
import { namedWriteHeaders } from "@/lib/page-account-client";

export const NHC_FAMILIES = {
  tropical_development: "Tropical development",
  active_cyclones: "Active cyclones",
  marine: "Marine",
  aviation_recon: "Aviation / reconnaissance",
} as const;

async function readSession() {
  const response = await fetch("/_backend/browser-session", {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
  });
  if (!response.ok)
    throw Object.assign(new Error("Sign in to use NHC guidance"), {
      status: response.status,
    });
  return browserSessionSchema.parse(await response.json());
}

/**
 * `write` makes it a POST in the name of `user`, the account of the page. A read is
 * made by the clock while a job runs, so it is no activity.
 */
export async function nhcRequest<T>(
  path: string,
  schema: z.ZodType<T>,
  write?: { payload: unknown; user: SessionUserPublic }
): Promise<T> {
  let headers: Record<string, string> = { ...BACKGROUND_READ };
  if (write) {
    headers = await namedWriteHeaders(write.user, readSession);
  }
  const response = await fetch(`/_backend/wxwatch/nhc/${path}`, {
    credentials: "same-origin",
    cache: "no-store",
    redirect: "error",
    headers,
    method: write ? "POST" : "GET",
    body: write ? JSON.stringify(write.payload) : undefined,
    signal: AbortSignal.timeout(15_000),
  });
  if (!response.ok) {
    let message =
      "NHC guidance unavailable. Check your connection and try again.";
    if (response.status === 403)
      message = "Your account is not authorised for this NHC operation";
    if (response.status === 422)
      message = "Check the selected sources, product and location";
    throw Object.assign(new Error(message), { status: response.status });
  }
  return schema.parse(await response.json());
}

export function nhcAssetUrl(assetId: string): string {
  return `/_backend/wxwatch/assets/${encodeURIComponent(assetId)}`;
}
