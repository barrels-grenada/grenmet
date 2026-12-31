import "server-only";

import { qcFlaggedListSchema, qcLimitsListSchema } from "@barrelsgd/api-client";
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { readSessionCookie } from "@/lib/server-session";

async function get(path: string): Promise<unknown> {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to view the value-check limits.");
  const response = await fetch(
    new URL(`${getAuthApiPrefix()}${path}`, getAuthApiBaseUrl()),
    {
      headers: {
        Cookie: `${getSessionCookieName()}=${encodeURIComponent(secret)}`,
      },
      cache: "no-store",
      redirect: "manual",
      signal: AbortSignal.timeout(10_000),
    }
  );
  if (response.status === 401)
    throw new Error("Sign in again to view the value-check limits.");
  // A 403 can be a missing key or a fresh-login or two-step requirement.
  if (response.status === 403)
    throw new Error("Your account cannot view the value-check limits.");
  if (!response.ok)
    throw new Error("The value-check limits are unavailable. Try again later.");
  return response.json();
}

/** Limits and recently flagged values from FastAPI (key `eregister.qc_limits.read`). */
export async function loadQcLimits() {
  const [limits, flags] = await Promise.all([
    get("/eregister/org/qc-limits"),
    get("/eregister/org/qc-flags?limit=25"),
  ]);
  return {
    flags: qcFlaggedListSchema.parse(flags).observations,
    limits: qcLimitsListSchema.parse(limits).limits,
  };
}
