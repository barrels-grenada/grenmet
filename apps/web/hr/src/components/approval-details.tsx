import type {
  AttendanceReviewPublic,
  RuleViolationPublic,
  TimesheetSummaryByShift,
  WorkflowInboxFact,
} from "@barrelsgd/api-client";
import type { ReactNode } from "react";
import { grenadaTime } from "@/lib/approval-time";
import type { ApprovalDetails } from "@/lib/hr-approvals";
import { codeLabel, formatRecordDate } from "@/lib/my-record-format";
import { overtimeWords, ruleLines } from "@/lib/roster-rule-words";

function hours(value: string | null | undefined): string {
  return value === null || value === undefined ? "—" : `${Number(value)} h`;
}

function Section({ children, title }: { children: ReactNode; title: string }) {
  return (
    <section
      aria-label={title}
      className="max-w-xl space-y-2 rounded-lg border p-4 text-sm"
    >
      <h2 className="text-base font-semibold">{title}</h2>
      {children}
    </section>
  );
}

function Rows({ rows }: { rows: [string, string][] }) {
  return (
    <dl className="grid grid-cols-[auto_1fr] gap-x-4 gap-y-1">
      {rows.map(([name, value]) => (
        <div className="contents" key={name}>
          <dt className="text-muted-foreground">{name}</dt>
          <dd className="wrap-anywhere">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

function factWords({ kind, value }: WorkflowInboxFact): string {
  switch (kind) {
    case "date":
      return formatRecordDate(value);
    case "code":
      return codeLabel(value);
    default:
      return value;
  }
}

/** What the form itself says, as the API gives it with the request. */
export function RequestFacts({
  facts,
}: {
  facts: readonly WorkflowInboxFact[] | undefined;
}) {
  return facts?.length ? (
    <Section title="What the form says">
      <Rows rows={facts.map((fact) => [fact.label, factWords(fact)])} />
    </Section>
  ) : null;
}

/** What the API gives to read before a decision. A read that failed says so. */
export function ApprovalDetailsView({ details }: { details: ApprovalDetails }) {
  if (!details.load.ok) {
    return details.load.reason === "unavailable" ? (
      <p role="alert">
        We could not load the details just now. Refresh the page before you
        decide.
      </p>
    ) : (
      <p className="text-muted-foreground text-sm">
        Your access does not include the details of this request.
      </p>
    );
  }
  switch (details.kind) {
    case "attendance":
      return details.load.ok ? (
        <Attendance review={details.load.value} />
      ) : null;
    case "exchange":
      return details.load.ok ? <Exchange rules={details.load.value} /> : null;
    default:
      return details.load.ok ? (
        <Timesheet summary={details.load.value} />
      ) : null;
  }
}

function Attendance({ review }: { review: AttendanceReviewPublic }) {
  const { corrections, current } = review;
  return (
    <>
      <Section title="Attendance">
        <Rows
          rows={[
            ["Employee", current.employee_name],
            [
              "Shift",
              `${current.shift_code}, ${formatRecordDate(current.shift_date)}`,
            ],
            ["Arrival", grenadaTime(current.arrived_at)],
            ["Departure", grenadaTime(current.departed_at)],
            ["Break", `${current.break_minutes ?? 0} min`],
            ["Time between", hours(current.elapsed_hours)],
            ["Recorded work", hours(current.actual_hours)],
            ["Overtime", overtimeWords(current.overtime_bands)],
            ...(current.notes
              ? ([["Notes", current.notes]] as [string, string][])
              : []),
          ]}
        />
        <p className="text-muted-foreground">Times are in Grenada.</p>
      </Section>
      {corrections.map((correction) => (
        <Section
          key={correction.id}
          title={`Correction, ${correction.review_status ? codeLabel(correction.review_status).toLowerCase() : "not sent"}`}
        >
          <Rows
            rows={[
              ["New arrival", grenadaTime(correction.arrived_at)],
              ["New departure", grenadaTime(correction.departed_at)],
              ["Break", `${correction.break_minutes} min`],
              ["Reason", correction.reason],
            ]}
          />
        </Section>
      ))}
    </>
  );
}

function Exchange({ rules }: { rules: RuleViolationPublic[] }) {
  const lines = ruleLines(rules);
  return (
    <Section title="Roster rules">
      {lines.length === 0 ? (
        <p>This exchange breaks no roster rule.</p>
      ) : (
        <>
          <p>
            This exchange breaks the rules below. The last approval then needs a
            reason.
          </p>
          <ul className="list-disc space-y-1 pl-5">
            {lines.map((line) => (
              <li key={line}>{line}</li>
            ))}
          </ul>
        </>
      )}
    </Section>
  );
}

function Timesheet({ summary }: { summary: TimesheetSummaryByShift }) {
  return (
    <Section title="Hours">
      <Rows
        rows={[
          ["On the roster", hours(summary.grand_total_roster)],
          ["Worked", hours(summary.grand_total_actual)],
          ["Overtime", hours(summary.grand_total_overtime)],
          ["Overtime by rate", overtimeWords(summary.overtime_bands)],
          ...summary.shifts.map((shift): [string, string] => [
            `Shift ${shift.shift_code}`,
            `${hours(shift.total_actual_hours)} in ${shift.entry_count} ${shift.entry_count === 1 ? "entry" : "entries"}`,
          ]),
        ]}
      />
    </Section>
  );
}
