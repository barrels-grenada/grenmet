import "server-only";
import type { CapEventIconsPublic } from "@barrelsgd/api-client";
import { capEventIconsPublicSchema } from "@barrelsgd/api-client";
import { cache } from "react";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";

const ICON_FETCH_TIMEOUT_MS = 1000;
const ICON_REVALIDATE_SECONDS = 300;

/**
 * The OASIS event terms with their OCHA icons (#1308), or null when the
 * `cap-oasis-event-terms` flag is off or the service cannot be read. Icons are
 * decoration: a failure shows the page without them and never blocks a warning
 * (the failure is still reported, except a slow answer). Cached for five minutes.
 */
export const fetchEventIcons = cache(
  async (): Promise<CapEventIconsPublic | null> => {
    try {
      const response = await fetch(`${env.CAP_API_URL}/api/cap/event-icons`, {
        next: { revalidate: ICON_REVALIDATE_SECONDS },
        signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`CAP event icons responded ${response.status}`);
      }
      const catalogue = capEventIconsPublicSchema.parse(await response.json());
      return catalogue.enabled ? catalogue : null;
    } catch (error) {
      if (error instanceof DOMException && error.name === "TimeoutError") {
        return null;
      }
      reportError(error, "cap-event-icons");
      return null;
    }
  }
);
