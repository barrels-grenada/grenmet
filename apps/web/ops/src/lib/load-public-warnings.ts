import "server-only";

import { publicWarningsSchema } from "@barrelsgd/api-client";
import { getAuthConfig } from "@/lib/auth-config";
import type { PublicWarningsRead } from "@/lib/public-warnings";
import { readFeed } from "@/lib/public-warnings";

const TIMEOUT_MS = 5000;

/**
 * The public weather warnings of GMS, from the list that the public site reads
 * (`GET /api/cap/warnings`, no sign-in). It never throws: the picture is shown
 * without it, and the screen then says that the warnings are not known.
 */
export async function loadPublicWarnings(): Promise<PublicWarningsRead> {
  try {
    const response = await fetch(
      `${getAuthConfig().authApiBaseUrl}/api/cap/warnings`,
      { cache: "no-store", signal: AbortSignal.timeout(TIMEOUT_MS) }
    );
    if (!response.ok) return { status: "unavailable" };
    return readFeed(
      publicWarningsSchema.parse(await response.json()),
      Date.now()
    );
  } catch {
    return { status: "unavailable" };
  }
}
