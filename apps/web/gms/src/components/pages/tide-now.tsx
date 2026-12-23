import { ArrowDownIcon, ArrowUpIcon } from "lucide-react";
import { Measure } from "@/components/measure";
import type { TideEvent } from "@/lib/almanac";
import { clock12, relativeDay } from "@/lib/clock";
import { localTime } from "@/lib/current-conditions";
import { tideCurve } from "@/lib/tide-curve";

const height = (event: TideEvent) => ({
  low: event.height_m_mllw,
  places: 1,
  quantity: "height" as const,
});

/** "9:52 p.m." today, "3:05 a.m. tomorrow" after midnight. */
function turnTime(event: TideEvent, now: Date): string {
  const time = clock12(localTime(event.time_local));
  const day = relativeDay(event.time_local.slice(0, 10), now);
  return day === "Tomorrow" ? `${time} tomorrow` : time;
}

/**
 * The answer first: is the water rising or falling, until when, and the coming
 * day as one line. The turns carry their time and height as text, so nothing
 * hangs on the drawing alone.
 */
export function TideNow({
  events,
  now,
}: {
  events: readonly TideEvent[];
  now: Date;
}) {
  const curve = tideCurve(events, now);
  if (!curve) return null;
  const Arrow = curve.isRising ? ArrowUpIcon : ArrowDownIcon;
  return (
    <figure className="rounded-gm-card bg-gm-navy text-gm-text-inverse mb-4 overflow-clip p-4 lg:p-6">
      <figcaption className="flex items-center gap-3">
        <Arrow aria-hidden="true" className="text-gm-accent size-8 shrink-0" />
        <span className="flex flex-col">
          <span className="text-nav leading-nav sm:text-heading-md sm:leading-heading-md font-bold">
            {curve.isRising ? "Rising" : "Falling"} until{" "}
            {turnTime(curve.next, now)}
          </span>
          <span className="text-body-sm leading-body-sm">
            Then {curve.isRising ? "high" : "low"} tide,{" "}
            <Measure measure={height(curve.next)} />
          </span>
        </span>
      </figcaption>
      <div className="relative mx-1 mt-10 mb-11 h-20 lg:h-28">
        <svg
          aria-hidden="true"
          className="size-full overflow-visible"
          preserveAspectRatio="none"
          viewBox="0 0 100 100"
        >
          <polygon
            className="fill-gm-text-inverse/10"
            points={`0,130 ${curve.points} 100,130`}
          />
          <polyline
            className="stroke-gm-accent fill-none"
            points={curve.points}
            strokeLinejoin="round"
            strokeWidth={2}
            vectorEffect="non-scaling-stroke"
          />
        </svg>
        <span
          aria-hidden="true"
          className="bg-gm-text-inverse ring-gm-navy absolute size-3 -translate-1/2 rounded-full ring-2"
          style={{ left: `${curve.now.x}%`, top: `${curve.now.y}%` }}
        />
        <ol aria-label="Coming tides">
          {curve.turns.map(({ event, x, y }, index) => {
            const isHigh = event.event_type === "HIGH";
            const isLast = index === curve.turns.length - 1;
            return (
              <li
                className={`text-caption leading-caption absolute flex flex-col whitespace-nowrap tabular-nums ${isHigh ? "-translate-y-full pb-1.5" : "pt-1.5"} ${isLast ? "-translate-x-full items-end" : "-translate-x-1/2 items-center"}`}
                key={event.time_utc}
                style={{ left: `${x}%`, top: `${y}%` }}
              >
                <span className="sr-only">
                  {isHigh ? "High tide" : "Low tide"}
                </span>
                <span className="font-bold">
                  {clock12(localTime(event.time_local))}
                </span>
                <span>
                  <Measure measure={height(event)} />
                </span>
              </li>
            );
          })}
        </ol>
      </div>
    </figure>
  );
}
