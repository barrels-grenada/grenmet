import type { Metadata } from "next";
import { BusAccessNeeded } from "@/components/bus/portal";
import { BusRunBoard } from "@/components/bus/run-board";
import { getRunBoard, getTransportAccess } from "@/db/transport/queries";
import { grenadaDay, parseDay } from "@/lib/transport/runs";

export const metadata: Metadata = {
  title: "Bus today",
  description:
    "The GAA staff bus runs of the day: what is late, what is under way and who drives.",
};

export const dynamic = "force-dynamic";

export default async function BusPage({
  searchParams,
}: {
  searchParams: Promise<{ day?: string | string[] }>;
}) {
  // Failures propagate to (admin)/error.tsx, which reports them and offers retry.
  const access = await getTransportAccess();
  if (!access.canView) {
    return <BusAccessNeeded />;
  }
  // Today has no day in its request, so an open board moves on at midnight.
  const asked = parseDay((await searchParams).day);
  const day = asked === grenadaDay(Date.now()) ? null : asked;
  const first = await getRunBoard(day);
  return <BusRunBoard day={day} first={first} key={day ?? "today"} />;
}
