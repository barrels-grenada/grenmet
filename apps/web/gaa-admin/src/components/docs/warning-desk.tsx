import { isStagingAddress } from "@barrelsgd/ui/lib/staging-address";
import type { ReactNode } from "react";
import { getCapDeskUrl } from "@/lib/env";
import { DocsLink } from "./docs-components";

const LIVE_HOST = "cap.barrels.gd";

/**
 * The staff guide's link to the live warning desk. On staging it leads to the
 * staging desk and says so. Anywhere but on the live site and on staging there is
 * no link, so that a test never starts on the live desk.
 */
export function WarningDesk({ children }: { children: ReactNode }) {
  const desk = getCapDeskUrl();
  if (desk && new URL(desk).hostname === LIVE_HOST) {
    return children;
  }
  if (!(desk && isStagingAddress(desk))) {
    return `${LIVE_HOST}/desk (not linked here)`;
  }
  return (
    <>
      <DocsLink href={desk}>{desk.replace("https://", "")}</DocsLink> (this link
      opens the <strong>STAGING</strong> desk; keep <strong>Status</strong> on
      Exercise)
    </>
  );
}
