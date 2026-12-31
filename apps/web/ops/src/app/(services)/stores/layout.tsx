import type { ReactNode } from "react";
import { ServiceFrame } from "@/components/services/service-frame";
import { CartProvider } from "@/lib/salesbus/cart-store";

/** The stores pages, with the list of what somebody is about to ask for. */
export default function StoresLayout({ children }: { children: ReactNode }) {
  return (
    <ServiceFrame service="stores">
      <CartProvider>{children}</CartProvider>
    </ServiceFrame>
  );
}
