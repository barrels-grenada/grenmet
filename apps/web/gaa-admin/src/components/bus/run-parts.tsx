import type { OfficeRunView } from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { cn } from "@barrelsgd/ui/lib/utils";
import {
  Ban,
  Check,
  CircleAlert,
  CircleDashed,
  Clock,
  Contrast,
  RefreshCw,
  TriangleAlert,
  X,
} from "lucide-react";
import type { StopMark } from "@/lib/transport/runs";
import {
  clock,
  dayLabel,
  endOf,
  lateBadge,
  needsSomebody,
  stopMark,
} from "@/lib/transport/runs";
import type { LiveBoard } from "./use-run-board";

/** A thumb's size on a phone, the portal's own size at a desk. */
export const ACTION_SIZE = "h-11 @2xl:h-9";

/** Red outline and words on the page's own ground: 4.5 to 1 in both themes. */
export const ALARM = "border-destructive text-destructive";

/** A capital for a badge that starts with "about". */
function capital(text: string): string {
  return text.charAt(0).toUpperCase() + text.slice(1);
}

/**
 * The state of a run in words, sign and colour. An `old` board is told in the
 * past tense and without colour, so nobody acts on it as if it were new. A run
 * that somebody is handling keeps its words and loses the red.
 */
export function RunBadge({
  old,
  past,
  run,
}: {
  old: boolean;
  /** The run belongs to a day that is over. */
  past: boolean;
  run: OfficeRunView;
}) {
  switch (run.standing) {
    case "late":
      return old ? (
        <Badge variant="outline">
          <Clock aria-hidden="true" /> Was not started
        </Badge>
      ) : (
        <Badge
          className={needsSomebody(run) ? ALARM : undefined}
          variant="outline"
        >
          <CircleAlert aria-hidden="true" /> Not started
        </Badge>
      );
    case "missed":
      return (
        <Badge
          className={!(old || past) && needsSomebody(run) ? ALARM : undefined}
          variant="outline"
        >
          <X aria-hidden="true" /> Missed
        </Badge>
      );
    case "under_way": {
      if (past) {
        return (
          <Badge variant="outline">
            <CircleDashed aria-hidden="true" /> Not ended
          </Badge>
        );
      }
      const late = lateBadge(run);
      if (old) {
        return (
          <Badge variant="outline">
            <Clock aria-hidden="true" /> Was under way
          </Badge>
        );
      }
      return late ? (
        <Badge variant="solid-warning">
          <TriangleAlert aria-hidden="true" /> {capital(late)}
        </Badge>
      ) : (
        <Badge className="border-info" variant="outline">
          <Contrast aria-hidden="true" className="text-info" /> Under way
        </Badge>
      );
    }
    case "ended": {
      const end = endOf(run);
      return (
        <Badge variant="solid-success">
          <Check aria-hidden="true" /> Ended
          {end ? ` ${clock(end)}` : ""}
        </Badge>
      );
    }
    case "cancelled":
      return (
        <Badge variant="outline">
          <Ban aria-hidden="true" /> Cancelled
        </Badge>
      );
    default:
      return (
        <Badge variant="outline">
          <Clock aria-hidden="true" /> Planned
        </Badge>
      );
  }
}

/** The timetable still waits for a confirmation of this run's times. */
export function UnconfirmedBadge({ run }: { run: OfficeRunView }) {
  if (run.timetableStatus !== "awaiting_confirmation") return null;
  return <Badge variant="light-warning">Time not confirmed</Badge>;
}

const DOT_STYLE = {
  marked: "bg-foreground border-foreground",
  not_marked: "border-muted-foreground border-dotted",
  to_come: "border-muted-foreground",
} as const satisfies Record<StopMark, string>;

export function StopDot({ mark }: { mark: StopMark }) {
  return (
    <span
      aria-hidden="true"
      className={cn(
        "inline-block size-2.5 shrink-0 rounded-full border-[1.5px]",
        DOT_STYLE[mark]
      )}
    />
  );
}

/** One dot for each stop. The words beside it say the same for a listener. */
export function StopDots({ run }: { run: OfficeRunView }) {
  if (run.stops.length === 0) return null;
  const marked = run.stops.filter((stop) => stop.reachedAt).length;
  return (
    <span className="flex flex-wrap gap-1">
      {run.stops.map((stop) => (
        <StopDot key={stop.sequence} mark={stopMark(run, stop)} />
      ))}
      <span className="sr-only">
        {marked} of {run.stops.length} stops marked.
      </span>
    </span>
  );
}

/** When the board was read. It is not announced: it changes all the time. */
export function CheckedLine({ live }: { live: LiveBoard }) {
  return (
    <>
      {dayLabel(live.board.day)}. Checked {clock(live.checkedAt)},{" "}
      {live.age.text}.{live.age.behind ? null : " Refreshes every 30 seconds."}
    </>
  );
}

/** Says at once, and keeps saying, that the board is not being refreshed. */
export function BehindNotice({ live }: { live: LiveBoard }) {
  return (
    <div role="status">
      {live.age.behind ? (
        <div className="bg-foreground text-background flex flex-wrap items-center justify-between gap-3 rounded-lg px-4 py-3 text-sm">
          <p>
            <strong className="font-semibold">
              This board could not be refreshed. It is from{" "}
              {clock(live.checkedAt)}.
            </strong>{" "}
            Runs may have moved on.
          </p>
          <Button
            className={cn("text-foreground", ACTION_SIZE)}
            disabled={live.refreshing}
            onClick={live.refresh}
            type="button"
            variant="outline"
          >
            <RefreshCw aria-hidden="true" /> Try again
          </Button>
        </div>
      ) : null}
    </div>
  );
}
