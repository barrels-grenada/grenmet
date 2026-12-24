import "server-only";

import {
  publicForecastSchema,
  publicWarningsSchema,
} from "@barrelsgd/api-client";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

async function readPublic<T>(
  url: URL,
  schema: { parse: (body: unknown) => T },
  area: string
): Promise<T | null> {
  try {
    const response = await fetch(url, {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(3000),
    });
    // A partial response cannot establish that there are no warnings.
    if (response.status !== 200) throw new Error(`HTTP ${response.status}`);
    return schema.parse(await response.json());
  } catch (error) {
    reportError(error, area);
    return null;
  }
}

export async function loadBasicHome() {
  const { authApiBaseUrl, authApiPrefix } = getAuthConfig();
  const prefix = authApiPrefix.endsWith("/")
    ? authApiPrefix.slice(0, -1)
    : authApiPrefix;
  const [warnings, forecast] = await Promise.all([
    readPublic(
      new URL("/api/cap/warnings", authApiBaseUrl),
      publicWarningsSchema,
      "gmsdash-public-warnings"
    ),
    readPublic(
      new URL(`${prefix}/wxproducts/public/forecast`, authApiBaseUrl),
      publicForecastSchema,
      "gmsdash-public-forecast"
    ),
  ]);
  // FastAPI selects today's period, including any evening outlook fallback.
  return { warnings, period: forecast?.periods[0] ?? null, readAt: Date.now() };
}
