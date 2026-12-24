import "server-only";

import {
  capGetPublicWarnings,
  publicForecastSchema,
  publicWarningsSchema,
  wxproductsPublicForecast,
} from "@barrelsgd/api-client";
import { requestApiClient } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

const TIMEOUT_MS = 3000;

/**
 * Public reads: no cookie, and never an answer from another address. A redirect
 * comes back as its 3xx and is refused below; Workers has no `redirect: "error"`.
 */
const PUBLIC_READ = {
  credentials: "omit",
  options: { redirect: "manual" },
} as const;

async function readPublic<T>(
  ask: () => PromiseLike<{ data: unknown; response: Response }>,
  schema: { parse: (body: unknown) => T },
  area: string
): Promise<T | null> {
  try {
    const { data, response } = await ask();
    // A partial response cannot establish that there are no warnings.
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    return schema.parse(data);
  } catch (error) {
    reportError(error, area);
    return null;
  }
}

export async function loadBasicHome() {
  // No access token: these are the reads that the public site makes.
  const client = await requestApiClient(getAuthConfig(), {
    timeoutMs: TIMEOUT_MS,
  });
  const [warnings, forecast] = await Promise.all([
    readPublic(
      () => capGetPublicWarnings({ client, ...PUBLIC_READ }),
      publicWarningsSchema,
      "gmsdash-public-warnings"
    ),
    readPublic(
      () => wxproductsPublicForecast({ client, ...PUBLIC_READ }),
      publicForecastSchema,
      "gmsdash-public-forecast"
    ),
  ]);
  // FastAPI selects today's period, including any evening outlook fallback.
  return { warnings, period: forecast?.periods[0] ?? null, readAt: Date.now() };
}
