import "server-only";
import { capEventIconsPublicSchema } from "@barrelsgd/api-client";
import type { EventIconCatalogue } from "@barrelsgd/gms/components/event-icon";
import { captureException } from "@sentry/nextjs";
import { cache } from "react";
import { env } from "@/lib/env";

const ICON_FETCH_TIMEOUT_MS = 3000;

/**
 * The OCHA event icons, or null when the `cap-oasis-event-terms` flag is off or the
 * service cannot be read. Icons are decoration: a failure shows the page without them
 * and never blocks a warning (the failure is still reported). Uncached like the
 * warning feed, because the flag and the warnings change together.
 */
export const fetchEventIcons = cache(
  async (): Promise<EventIconCatalogue | null> => {
    try {
      const response = await fetch(`${env.CAP_API_URL}/api/cap/event-icons`, {
        cache: "no-store",
        signal: AbortSignal.timeout(ICON_FETCH_TIMEOUT_MS),
      });
      if (!response.ok) {
        throw new Error(`CAP event icons responded ${response.status}`);
      }
      const catalogue = capEventIconsPublicSchema.parse(await response.json());
      return catalogue.enabled ? catalogue : null;
    } catch (error) {
      captureException(error, { tags: { area: "cap-event-icons" } });
      return null;
    }
  }
);
