import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { WmoDeliveriesPanel } from "@/components/wxproducts/wmo-deliveries-panel";
import { loadWmoDeliveries } from "@/lib/wxproducts/wmo-deliveries";

export const metadata: Metadata = {
  title: "WMO deliveries",
  description: "Daily SYNOP delivery figures for station 78958.",
};

export default async function WmoDeliveriesPage() {
  const deliveries = await loadWmoDeliveries();
  return (
    <div className="space-y-5">
      <PageHeader
        description="How many hourly SYNOP reports eRegister sent for station 78958, per day."
        title="WMO deliveries"
      />
      <Link
        className="text-sm underline underline-offset-4"
        href="/wxproducts/hourly"
      >
        Back to the register
      </Link>
      {deliveries ? (
        <WmoDeliveriesPanel deliveries={deliveries} />
      ) : (
        <p
          className="max-w-2xl rounded-md border px-4 py-3 text-sm"
          role="note"
        >
          These figures need register access (the observe, QC or send role).
          Your account does not have it.
        </p>
      )}
    </div>
  );
}
