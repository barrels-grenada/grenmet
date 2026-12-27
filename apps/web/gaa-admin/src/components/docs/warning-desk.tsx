import { isStagingAddress } from "@barrelsgd/ui/lib/staging-address";
import type { ReactNode } from "react";
import { getCapDeskUrl } from "@/lib/env";
import { DocsLink } from "./docs-components";

/**
 * The staff guide's link to the live warning desk. On staging it leads to the
 * staging desk and says so, so that a test never starts on the live desk.
 */
export function WarningDesk({ children }: { children: ReactNode }) {
  const desk = getCapDeskUrl();
  if (!(desk && isStagingAddress(desk))) {
    return children;
  }
  return (
    <>
      <DocsLink href={desk}>{desk.replace("https://", "")}</DocsLink> (this link
      opens the <strong>STAGING</strong> desk; keep <strong>Status</strong> on
      Exercise)
    </>
  );
}
