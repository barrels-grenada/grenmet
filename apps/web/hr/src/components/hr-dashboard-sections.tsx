import { PageSection } from "@barrelsgd/admin-kit/components/page-section";
import { cn } from "@barrelsgd/ui/lib/utils";
import { Check } from "lucide-react";
import type { Route } from "next";
import Link from "next/link";
import type { RosterCover, SectionLoad } from "@/lib/hr-dashboard";
import type {
  LeaveWaitingSummary,
  PayrollSummary,
  StepState,
} from "@/lib/hr-dashboard-model";
import { waitingWords } from "@/lib/hr-dashboard-model";
import { dayHeading } from "@/lib/roster-format";

const LINK_CLASS =
  "inline-flex min-h-11 items-center text-sm font-medium underline-offset-4 hover:underline";

/** Said in place of a section whose read failed; never an empty list. */
function Unavailable({ title }: Readonly<{ title: string }>) {
  return (
    <PageSection title={title}>
      <p className="text-muted-foreground text-sm" role="alert">
        We could not load this just now. Refresh the page to try again.
      </p>
    </PageSection>
  );
}

/** A written status with a dot: colour is never the only signal. */
function Status({
  children,
  tone,
}: Readonly<{ children: string; tone: "ok" | "short" }>) {
  return (
    <span
      className={cn(
        "inline-flex items-center gap-1.5 rounded-full px-2 py-0.5 text-xs font-medium whitespace-nowrap",
        tone === "ok"
          ? "bg-success/10 text-success"
          : "bg-destructive/10 text-destructive"
      )}
    >
      <span
        aria-hidden="true"
        className={cn(
          "size-1.5 rounded-full",
          tone === "ok" ? "bg-success" : "bg-destructive"
        )}
      />
      {children}
    </span>
  );
}

export function LeaveToApprove({
  load,
  reviewHref,
}: Readonly<{ load: SectionLoad<LeaveWaitingSummary>; reviewHref?: string }>) {
  if (!load.ok) {
    return load.reason === "unavailable" ? (
      <Unavailable title="Leave to approve" />
    ) : null;
  }
  const { items, oldestDays } = load.value;
  const description =
    items.length === 0
      ? undefined
      : `${items.length} waiting${oldestDays === null ? "" : ` · oldest ${waitingWords(oldestDays)}`}`;
  return (
    <PageSection
      actions={
        reviewHref && items.length > 0 ? (
          <a className={LINK_CLASS} href={reviewHref}>
            Review in GMS Admin
          </a>
        ) : undefined
      }
      className="lg:col-span-2"
      description={description}
      empty={{
        title: "Nothing waiting",
        description: "No leave requests are waiting for your approval.",
      }}
      isEmpty={items.length === 0}
      title="Leave to approve"
    >
      <ul className="divide-y">
        {items.map((item) => (
          <li
            className="flex flex-wrap items-center justify-between gap-x-3 gap-y-1 py-2.5"
            key={item.instanceId}
          >
            <div className="min-w-0">
              <p className="truncate text-sm font-medium">{item.who}</p>
              <p className="text-muted-foreground truncate text-xs">
                {item.department}
              </p>
            </div>
            <p className="text-muted-foreground text-xs">
              Waiting {waitingWords(item.waitingDays)}
            </p>
          </li>
        ))}
      </ul>
    </PageSection>
  );
}

function formatDay(isoDate: string): string {
  const { day } = dayHeading(isoDate);
  return day;
}

function stepNote(state: StepState, endDate: string): string {
  if (state === "done") {
    return "Done";
  }
  return state === "current" ? `Now · period ends ${formatDay(endDate)}` : "";
}

export function PayrollPeriod({
  load,
  payrollHref,
}: Readonly<{
  load: SectionLoad<PayrollSummary | null>;
  payrollHref: string;
}>) {
  if (!load.ok) {
    return load.reason === "unavailable" ? (
      <Unavailable title="Payroll period" />
    ) : null;
  }
  const summary = load.value;
  return (
    <PageSection
      actions={
        <Link className={LINK_CLASS} href={payrollHref as Route}>
          Payroll
        </Link>
      }
      description={
        summary
          ? `${summary.calendar} · ${formatDay(summary.startDate)} to ${formatDay(summary.endDate)}`
          : undefined
      }
      empty={{
        title: "No pay period yet",
        description: "Pay periods appear here once payroll is set up.",
      }}
      isEmpty={summary === null}
      title="Payroll period"
    >
      {summary ? (
        <ol className="space-y-3">
          {summary.steps.map((step, index) => (
            <li
              aria-current={step.state === "current" ? "step" : undefined}
              className="flex items-center gap-3"
              key={step.name}
            >
              <span
                aria-hidden="true"
                className={cn(
                  "flex size-6 shrink-0 items-center justify-center rounded-full text-xs",
                  step.state === "done" && "bg-success text-primary-foreground",
                  step.state === "current" &&
                    "border-primary text-primary border-2 font-bold",
                  step.state === "upcoming" && "text-muted-foreground border"
                )}
              >
                {step.state === "done" ? (
                  <Check className="size-3.5" />
                ) : (
                  index + 1
                )}
              </span>
              <span
                className={cn(
                  "text-sm",
                  step.state === "current" && "font-semibold"
                )}
              >
                {step.name}
              </span>
              <span className="text-muted-foreground text-xs">
                {stepNote(step.state, summary.endDate)}
              </span>
            </li>
          ))}
        </ol>
      ) : null}
    </PageSection>
  );
}

export function RosterGaps({
  load,
  rosterHref,
}: Readonly<{ load: SectionLoad<RosterCover>; rosterHref: string }>) {
  if (!load.ok) {
    return load.reason === "unavailable" ? (
      <Unavailable title="Roster cover today" />
    ) : null;
  }
  const { date, failed, rows } = load.value;
  const { weekday, day } = dayHeading(date);
  return (
    <PageSection
      actions={
        <Link className={LINK_CLASS} href={rosterHref as Route}>
          Open the roster
        </Link>
      }
      className="lg:col-span-2"
      description={`${weekday} ${day}`}
      empty={{
        title: "No shifts today",
        description: "No one is rostered to work today.",
      }}
      isEmpty={rows.length === 0}
      title="Roster cover today"
    >
      <div className="overflow-x-auto">
        <table className="w-full text-sm">
          <caption className="sr-only">
            People rostered today and how many of them are away
          </caption>
          <thead className="text-muted-foreground text-left text-xs">
            <tr>
              <th className="pb-2 font-medium" scope="col">
                Department
              </th>
              <th className="pb-2 font-medium" scope="col">
                Shift
              </th>
              <th className="pb-2 font-medium" scope="col">
                Available
              </th>
              <th className="pb-2 text-right font-medium" scope="col">
                Status
              </th>
            </tr>
          </thead>
          <tbody className="divide-y">
            {rows.map((row) => (
              <tr key={`${row.department}-${row.shift}`}>
                <td className="py-2.5 pr-3 font-medium">{row.department}</td>
                <td className="py-2.5 pr-3">{row.shift}</td>
                <td className="py-2.5 pr-3 tabular-nums">
                  {row.rostered - row.away} of {row.rostered}
                </td>
                <td className="py-2.5 text-right">
                  {row.away > 0 ? (
                    <Status tone="short">{`${row.away} away`}</Status>
                  ) : (
                    <Status tone="ok">Full</Status>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {failed > 0 ? (
        <p className="text-muted-foreground mt-3 text-xs" role="status">
          {failed === 1
            ? "One department could not be read."
            : `${failed} departments could not be read.`}
        </p>
      ) : null}
    </PageSection>
  );
}
