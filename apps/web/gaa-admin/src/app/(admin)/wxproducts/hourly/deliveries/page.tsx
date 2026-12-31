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
  const read = await loadWmoDeliveries();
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
      <Link
        className="ml-4 text-sm underline underline-offset-4"
        href="/wxproducts/hourly/missing"
      >
        Missing hours and recovery
      </Link>
      {read.ok ? (
        <WmoDeliveriesPanel deliveries={read.data} />
      ) : (
        <div className="space-y-2 text-sm" role="alert">
          <p>{read.message}</p>
          <Link
            className="text-info underline underline-offset-4"
            href="/wxproducts/hourly/deliveries"
          >
            Try again
          </Link>
        </div>
      )}
    </div>
  );
}
