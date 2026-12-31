import type { ReactNode } from "react";
import { forwardMovedService } from "@/lib/services-moved";
import { switchedOn } from "@/lib/switched-on";

/** Janitor is moving to Operations: its addresses are sent on once the switch is on. */
export default async function JanitorLayout({
  children,
}: {
  children: ReactNode;
}) {
  const on = await switchedOn(["ops-airport-services"]);
  if (on.has("ops-airport-services")) await forwardMovedService();
  return children;
}
