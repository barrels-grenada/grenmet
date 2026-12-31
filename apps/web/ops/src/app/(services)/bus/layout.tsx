import type { ReactNode } from "react";
import { ServiceFrame } from "@/components/services/service-frame";

export default function BusLayout({ children }: { children: ReactNode }) {
  return <ServiceFrame service="bus">{children}</ServiceFrame>;
}
