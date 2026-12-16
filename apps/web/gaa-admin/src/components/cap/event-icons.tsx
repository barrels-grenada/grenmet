"use client";

import type { EventIconCatalogue } from "@barrelsgd/gms/components/event-icon";
import { createContext, type ReactNode, useContext } from "react";

const EventIconsContext = createContext<EventIconCatalogue | null>(null);

/**
 * Hands the OCHA event icons (#1308) to the warning desk. The cap layout loads them
 * and passes `null` while the `cap-oasis-event-terms` flag is off or the load fails;
 * unlike the GMS catalogue, nothing depends on them, so there is no error to throw.
 */
export function EventIconsProvider({
  catalogue,
  children,
}: {
  catalogue: EventIconCatalogue | null;
  children: ReactNode;
}) {
  return (
    <EventIconsContext.Provider value={catalogue}>
      {children}
    </EventIconsContext.Provider>
  );
}

/** The icons, or null (flag off, not loaded, or outside the cap desk). */
export function useEventIcons(): EventIconCatalogue | null {
  return useContext(EventIconsContext);
}
