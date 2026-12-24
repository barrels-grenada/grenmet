import type { Metadata } from "next";
import Link from "next/link";
import { PageHeader } from "@/components/layout/page-header";
import { MissingHoursDay } from "@/components/missing-hours/missing-hours-day";
import {
  cleanDay,
  FIRST_DAY,
  loadMissingHours,
} from "@/lib/missing-hours/missing-hours";

export const metadata: Metadata = {
  title: "Missing hours",
  description: "Which hours of station 78958 have no report, with recovery.",
};

interface Props {
  searchParams: Promise<{ day?: string | string[] }>;
}

export default async function MissingHoursPage({ searchParams }: Props) {
  const day = cleanDay((await searchParams).day);
  const read = await loadMissingHours(day);
  return (
    <div className="space-y-5">
      <PageHeader
        description="Each hour station 78958 is expected to report, and whether its SYNOP reached WIS2. Check and recover looks in the register and queues an accepted report that was never sent."
        title="Missing hours"
      />
      <Link
        className="text-sm underline underline-offset-4"
        href="/wxproducts/hourly"
      >
        Back to the register
      </Link>
      {/* A plain GET form: works before hydration and with scripts off. */}
      <form className="flex flex-wrap items-end gap-3 text-sm" method="get">
        <label className="space-y-1">
          <span className="block">Day (UTC)</span>
          <input
            className="rounded-md border px-2 py-1"
            defaultValue={day}
            min={FIRST_DAY}
            name="day"
            type="date"
          />
        </label>
        <button
          className="rounded-md border px-3 py-1 font-medium"
          type="submit"
        >
          Show
        </button>
      </form>
      {read.ok ? (
        <MissingHoursDay report={read.data} />
      ) : (
        <p role="alert">{read.message}</p>
      )}
    </div>
  );
}
