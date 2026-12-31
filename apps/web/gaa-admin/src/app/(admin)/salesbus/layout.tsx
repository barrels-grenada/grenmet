import type { ReactNode } from "react";
import { CartProvider } from "@/lib/salesbus/cart-store";
import { forwardMovedService } from "@/lib/services-moved";
import { switchedOn } from "@/lib/switched-on";

/**
 * Scopes the SalesBus cart context to the /salesbus subsection. SalesBus is moving to
 * Operations (Stores): its addresses are sent on once the switch is on.
 */
export default async function SalesbusLayout({
  children,
}: {
  children: ReactNode;
}) {
  const on = await switchedOn(["ops-airport-services"]);
  if (on.has("ops-airport-services")) await forwardMovedService();
  return <CartProvider>{children}</CartProvider>;
}
