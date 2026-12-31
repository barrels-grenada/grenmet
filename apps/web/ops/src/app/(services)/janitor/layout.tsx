import type { ReactNode } from "react";
import { ServiceFrame } from "@/components/services/service-frame";

export default function JanitorLayout({ children }: { children: ReactNode }) {
  return <ServiceFrame service="janitor">{children}</ServiceFrame>;
}
