import { Badge } from "@barrelsgd/ui/components/ui/badge";
import { cn } from "@barrelsgd/ui/lib/utils";
import { isOut } from "@/lib/shift/sent-reports";
import { switchedOn } from "@/lib/switched-on";
import { dualClock, upcomingDeadlines } from "./next-issues";
import { loadSentReports, readShiftSettings } from "./shift-loaders";

/** What is due next, soonest first; the one due within the hour is tinted. */
export async function NextIssuesPanel() {
  const on = (await switchedOn(["met-shift-page"])).has("met-shift-page");
  const [settings, reports] = on
    ? await Promise.all([readShiftSettings(), loadSentReports()])
    : [null, null];
  const now = new Date();
  const deadlines = upcomingDeadlines(
    now,
    5,
    settings?.ok ? settings.data.tafIssueTime : undefined,
    settings?.ok ? settings.data.shiftDuties : undefined,
    // When it cannot be read, a TAF that is out stays listed until its time.
    (validFrom, due) =>
      reports?.ok === true && isOut("TAF", validFrom, due, reports.data, now)
  );

  return (
    <section
      aria-labelledby="next-issues-title"
      className="bg-card text-card-foreground rounded-xl border"
    >
      <div className="flex items-center justify-between gap-3 border-b px-4 py-3">
        <h2 className="text-sm font-semibold" id="next-issues-title">
          Next issues
        </h2>
        <span className="text-muted-foreground font-mono text-xs">
          {dualClock(now)}
        </span>
      </div>
      <ol className="grid divide-y sm:grid-cols-2 sm:divide-y-0 lg:grid-cols-5 lg:divide-x">
        {deadlines.map((deadline) => (
          <li
            className={cn(
              "px-4 py-3",
              deadline.dueSoon && "bg-primary-soft text-primary-soft-foreground"
            )}
            key={deadline.id}
          >
            <p className="font-mono text-lg font-semibold tabular-nums">
              {deadline.clock}
            </p>
            <p className="mt-0.5 text-sm">{deadline.title}</p>
            <Badge
              className="mt-2"
              variant={deadline.dueSoon ? "light-warning" : "light-light"}
            >
              {deadline.state}
            </Badge>
          </li>
        ))}
      </ol>
      {settings && !settings.ok ? (
        <p className="text-muted-foreground border-t px-4 py-2 text-xs">
          {settings.message} These are the usual times.
        </p>
      ) : null}
    </section>
  );
}
