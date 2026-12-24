import type { Metadata } from "next";
import { notFound } from "next/navigation";
import { BusAccessNeeded } from "@/components/bus/portal";
import { BusRunDetail } from "@/components/bus/run-detail";
import { getRunBoard, getTransportAccess } from "@/db/transport/queries";
import { parseDay } from "@/lib/transport/runs";

export const metadata: Metadata = {
  title: "Bus run",
  description:
    "One run of the GAA staff bus: its driver, its bus and its stops.",
};

export const dynamic = "force-dynamic";

export default async function BusRunPage({
  params,
}: {
  params: Promise<{ day: string; tripId: string }>;
}) {
  const { day: dayParam, tripId: tripParam } = await params;
  const day = parseDay(dayParam);
  const tripId = Number(tripParam);
  if (day === null || !(Number.isSafeInteger(tripId) && tripId > 0)) notFound();

  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const access = await getTransportAccess();
  if (!access.canView) {
    return <BusAccessNeeded />;
  }
  // The page tells of a run that is not there: a refresh may bring it back.
  const first = await getRunBoard(day);
  return (
    <BusRunDetail
      day={day}
      first={first}
      key={`${day}-${tripId}`}
      tripId={tripId}
    />
  );
}
