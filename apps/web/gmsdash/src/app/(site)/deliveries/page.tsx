import type { Metadata } from "next";
import { WmoDeliveriesPanel } from "@/components/wmo-deliveries-panel";
import { GuidanceApiError, getWmoDeliveries } from "@/lib/api";
import { requireSession } from "@/lib/session";

export const metadata: Metadata = {
  title: "WMO deliveries",
  description: "Daily SYNOP delivery figures for station 78958.",
};

export const dynamic = "force-dynamic";

export default async function DeliveriesPage() {
  const session = await requireSession("/deliveries");

  let deliveries: Awaited<ReturnType<typeof getWmoDeliveries>> | null = null;
  try {
    deliveries = await getWmoDeliveries(session.accessToken);
  } catch (error) {
    if (!(error instanceof GuidanceApiError && error.status === 403)) {
      throw error;
    }
  }

  return (
    <div className="space-y-4">
      <h1 className="text-2xl font-semibold">WMO deliveries</h1>
      {deliveries ? (
        <WmoDeliveriesPanel deliveries={deliveries} />
      ) : (
        <p className="bg-muted max-w-2xl rounded-md border px-4 py-3 text-sm">
          These figures are for Grenada Meteorological Service staff with
          eRegister access. Your account does not have it.
        </p>
      )}
    </div>
  );
}
