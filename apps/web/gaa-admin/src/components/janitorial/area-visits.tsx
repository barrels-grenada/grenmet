import type { JanitorialOverviewArea } from "@barrelsgd/api-client";
import {
  capital,
  personName,
  visitFacts,
  visitTime,
  when,
} from "@/lib/janitorial/today";

/** Who was at the area on this shift and when, the newest visit first. */
export function AreaVisits({
  area,
  now,
}: {
  area: Pick<JanitorialOverviewArea, "status" | "visits">;
  now: string;
}) {
  if (area.visits.length === 0) return <p>No visits on this shift.</p>;
  // A visit sent late stands where it happened, not where it arrived.
  const newest = area.visits.toSorted(
    (a, b) => Date.parse(visitTime(b)) - Date.parse(visitTime(a))
  );
  return (
    <ul className="divide-border divide-y">
      {newest.map((visit) => (
        <li className="py-2 break-words tabular-nums" key={visit.visitId}>
          <p className="font-medium">
            {capital(when(visitTime(visit), now))}, {personName(visit)}
          </p>
          <p>{visitFacts(visit, area.status, now)}</p>
        </li>
      ))}
    </ul>
  );
}
