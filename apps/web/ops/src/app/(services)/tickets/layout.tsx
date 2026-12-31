import type { ReactNode } from "react";
import { ServiceFrame } from "@/components/services/service-frame";

/** The tickets of the airport's staff (#5245). Each page asks the release switch. */
export default function TicketsLayout({ children }: { children: ReactNode }) {
  return <ServiceFrame service="tickets">{children}</ServiceFrame>;
}
