import { StatTile } from "@barrelsgd/admin-kit/components/stat-tile";
import { CalendarCheck, Clock, UserX } from "lucide-react";
import type { WeekNumbers as Numbers } from "@/lib/studio-today";

/** The week's numbers, each a value with its words (never colour alone). */
export function WeekNumbers({ numbers }: Readonly<{ numbers: Numbers }>) {
  return (
    <section aria-labelledby="week-title" className="space-y-3">
      <h2 className="text-lg font-semibold" id="week-title">
        This week
      </h2>
      <div className="grid gap-3 sm:grid-cols-3">
        <StatTile
          icon={<CalendarCheck />}
          label="Bookings"
          value={numbers.total}
          {...(numbers.comparison ? { status: numbers.comparison } : {})}
        />
        <StatTile
          icon={<Clock />}
          label="Still to come"
          status="Not yet finished"
          value={numbers.comingUp}
        />
        <StatTile
          icon={<UserX />}
          label="No-shows"
          status="Marked on the booking"
          value={numbers.noShows}
        />
      </div>
    </section>
  );
}
