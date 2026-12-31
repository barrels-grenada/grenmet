import type { TideEvent } from "@/lib/almanac";

/** Predicted turns shown after now: about one day of them. */
const TURNS_AHEAD = 4;
/** Points drawn between two turns; enough for a smooth line at any width. */
const STEPS = 12;

export interface TideTurn {
  event: TideEvent;
  /** Across and down the drawing, 0 to 100. */
  x: number;
  y: number;
}

export interface TideCurve {
  /** True while the water rises towards the next turn. */
  isRising: boolean;
  next: TideEvent;
  now: { x: number; y: number };
  /** SVG points in a 100 by 100 box. */
  points: string;
  /** The turns still to come, in order. */
  turns: TideTurn[];
}

/** The predicted turns after `now`, soonest first. */
export function tidesAhead(
  events: readonly TideEvent[],
  now: Date
): TideEvent[] {
  return events.filter((event) => Date.parse(event.time_utc) > now.getTime());
}

/**
 * The tide from the last turn to about a day ahead. Only the turns are
 * predictions: the line between two of them is the half cosine water follows
 * in a tide table's rule of twelfths, so the page never states a height for
 * "now". Null when `now` has no turn on both sides.
 */
export function tideCurve(
  events: readonly TideEvent[],
  now: Date
): TideCurve | null {
  const time = now.getTime();
  const ahead = tidesAhead(events, now).slice(0, TURNS_AHEAD);
  const last = events.findLast((event) => Date.parse(event.time_utc) <= time);
  const [next] = ahead;
  if (!(last && next)) return null;
  const shown = [last, ...ahead];
  const times = shown.map((event) => Date.parse(event.time_utc));
  const heights = shown.map((event) => event.height_m_mllw);
  const start = times[0] ?? 0;
  const span = (times.at(-1) ?? 0) - start;
  const low = Math.min(...heights);
  const range = Math.max(...heights) - low || 1;
  const across = (at: number) => ((at - start) / span) * 100;
  const down = (height: number) => 100 - ((height - low) / range) * 100;
  const between = (index: number, share: number) => {
    const from = heights[index] ?? 0;
    const to = heights[index + 1] ?? from;
    return from + ((to - from) * (1 - Math.cos(Math.PI * share))) / 2;
  };
  const points: string[] = [];
  for (let index = 0; index < shown.length - 1; index += 1) {
    const from = times[index] ?? 0;
    const to = times[index + 1] ?? from;
    for (let step = index === 0 ? 0 : 1; step <= STEPS; step += 1) {
      const share = step / STEPS;
      points.push(
        `${across(from + (to - from) * share).toFixed(2)},${down(between(index, share)).toFixed(2)}`
      );
    }
  }
  const share = (time - start) / ((times[1] ?? time) - start);
  return {
    isRising: next.event_type === "HIGH",
    next,
    now: { x: across(time), y: down(between(0, share)) },
    points: points.join(" "),
    turns: ahead.map((event, index) => ({
      event,
      x: across(times[index + 1] ?? 0),
      y: down(event.height_m_mllw),
    })),
  };
}
