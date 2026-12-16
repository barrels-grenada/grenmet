import type { GmsCataloguePublic } from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { EventIconsProvider } from "@/components/cap/event-icons";
import { GmsCatalogueProvider } from "@/components/cap/gms-catalogue";
import { loadGmsCatalogue } from "@/db/cap/queries";
import { getEventIcons } from "@/lib/cap-api";
import { reportError } from "@/lib/report-error";

/**
 * Loads the GMS warning catalogue for the warning desk. If the load fails, the page
 * still renders: only the panels that need the catalogue show an error.
 */
export default async function CapLayout({ children }: { children: ReactNode }) {
  let catalogue: GmsCataloguePublic | null = null;
  try {
    catalogue = await loadGmsCatalogue();
  } catch (error) {
    reportError(error, "gms-catalogue-layout");
  }
  const icons = await getEventIcons();
  return (
    <GmsCatalogueProvider catalogue={catalogue}>
      <EventIconsProvider catalogue={icons}>{children}</EventIconsProvider>
    </GmsCatalogueProvider>
  );
}
