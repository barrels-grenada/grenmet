import "server-only";
import { capEventIconsPublicSchema } from "@barrelsgd/api-client";
import type { EventIconCatalogue } from "@barrelsgd/gms/components/event-icon";
import { captureException } from "@sentry/nextjs";
import { cache } from "react";
import { env } from "@/lib/env";

const ICON_FETCH_TIMEOUT_MS = 1000;
const ICON_REVALIDATE_SECONDS = 300;

/**
 * The OCHA event icons, or null when the `cap-oasis-event-terms` flag is off or the
 * service cannot be read. Icons are decoration: a failure shows the page without them
 * and never blocks a warning (the failure is still reported). Cached for
 * five minutes: icons are decoration, so a flag change may take that long to show.
 */
export const fetchEventIcons = cache(
  async (): Promise<EventIconCatalogue | null> => {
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
      // A slow icon service is routine and the page is fine without icons: no event.
      if (error instanceof DOMException && error.name === "TimeoutError") {
        return null;
      }
      captureException(error, { tags: { area: "cap-event-icons" } });
      return null;
    }
  }
);
