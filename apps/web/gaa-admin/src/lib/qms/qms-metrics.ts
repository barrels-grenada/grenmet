import "server-only";

import { qmsMetricsSchema } from "@barrelsgd/api-client";
import {
  getAuthApiBaseUrl,
  getAuthApiPrefix,
  getSessionCookieName,
} from "@/lib/auth-config";
import { readSessionCookie } from "@/lib/server-session";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export interface QmsRange {
  end?: string;
  start?: string;
}

/** Keeps only well-formed `YYYY-MM-DD` values; FastAPI validates the range itself. */
export function cleanRange(input: {
  end?: string | string[];
  start?: string | string[];
}): QmsRange {
  const pick = (value: string | string[] | undefined) =>
    typeof value === "string" && DAY.test(value) ? value : undefined;
  return { end: pick(input.end), start: pick(input.start) };
}

/**
 * QMS metrics from FastAPI (`GET /eregister/org/qms-metrics`, key
 * `eregister.qms.read`), called with the signed-in session cookie. A 403 can be a
 * missing key or a fresh-login or two-step requirement, so it gets one message.
 */
export async function loadQmsMetrics(range: QmsRange = {}) {
  const secret = await readSessionCookie();
  if (!secret) throw new Error("Sign in to view quality metrics.");
  const query = new URLSearchParams();
  if (range.start) query.set("start", range.start);
  if (range.end) query.set("end", range.end);
  const response = await fetch(
    new URL(
      `${getAuthApiPrefix()}/eregister/org/qms-metrics?${query}`,
      getAuthApiBaseUrl()
    ),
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
    throw new Error("Sign in again to view quality metrics.");
  if (response.status === 403)
    throw new Error("Your account cannot view quality metrics.");
  if (response.status === 422)
    throw new Error("Choose a valid range: up to 366 days, start before end.");
  if (!response.ok)
    throw new Error("Quality metrics are unavailable. Try again later.");
  return qmsMetricsSchema.parse(await response.json());
}
