import type { LostAssignment } from "@barrelsgd/api-client";
import { clock, dayLabel, directionText } from "@/lib/transport/runs";

/**
 * Drivers who were given a run that the timetable in force does not have. Their
 * app does not show it any more, so somebody has to tell them.
 */
export function LostAssignmentList({
  items,
  withDay = false,
}: {
  items: readonly LostAssignment[];
  withDay?: boolean;
}) {
  return (
    <ul className="list-disc space-y-1 pl-5 text-sm break-words">
      {items.map((item) => (
        <li
          key={`${item.serviceDate}-${item.departsAt}-${item.routeNumber}-${item.cancelled}-${item.driverUserId}`}
        >
          <strong className="font-semibold">
            {item.cancelled
              ? "Cancelled run, cancel the right bus again"
              : (item.driverName ?? "Driver without a name")}
          </strong>
          : {withDay ? `${dayLabel(item.serviceDate)}, ` : ""}
          {clock(item.departsAt)}, Route {item.routeNumber}, {item.routeName},{" "}
          {directionText(item)}
        </li>
      ))}
    </ul>
  );
}
