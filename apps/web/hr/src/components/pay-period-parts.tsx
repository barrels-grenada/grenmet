import type {
  PayItemTotal,
  PayLinePublic,
  PayPeriodDetail,
  PayRunKind,
  PaySummaryPublic,
} from "@barrelsgd/api-client";
import { Badge } from "@barrelsgd/ui/components/ui/badge";
import type { Route } from "next";
import Link from "next/link";
import { DoneMessage } from "@/components/done-message";
import type { PeriodRef } from "@/components/pay-period-forms";
import {
  AddPayLineForm,
  PayFileForm,
  PeriodChangeForm,
  RemovePayLineForm,
  ReturnPeriodForm,
} from "@/components/pay-period-forms";
import {
  PayrollList,
  PayrollReadProblem,
  PayrollSection,
  ROW_CLASS,
  RuleStateBadge,
} from "@/components/payroll-config";
import type { loadLineChoices } from "@/lib/hr-payroll-work";
import { formatMinorAmount, formatRecordDate } from "@/lib/my-record-format";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";
import type { IssueBlocker } from "@/lib/pay-issue-blockers";
import type { PayFile } from "@/lib/pay-period-shared";
import {
  dayOf,
  lineOrigin,
  PAY_FILE_WORDS,
  PAY_FILES,
  PERIOD_DONE,
  PERIOD_STATUS,
  periodName,
  quantityWords,
  RUN_LABEL,
} from "@/lib/pay-period-shared";

const LINK_CLASS =
  "inline-flex min-h-11 w-fit items-center text-sm font-medium underline-offset-4 hover:underline aria-[current=page]:underline";

function pick(words: Record<string, string>, raw: QueryValue) {
  const key = first(raw);
  return key !== undefined && Object.hasOwn(words, key) ? words[key] : null;
}

/** What was done, and why a file did not come. Only fixed sentences. */
export function PeriodNotices({
  done,
  file,
}: {
  done: QueryValue;
  file: QueryValue;
}) {
  const doneWords = pick(PERIOD_DONE, done);
  const fileWords = pick(PAY_FILE_WORDS, file);
  return (
    <>
      {doneWords ? (
        <DoneMessage key={doneWords}>{doneWords}</DoneMessage>
      ) : null}
      {fileWords ? <p role="alert">{fileWords}</p> : null}
    </>
  );
}

export function PeriodLinks({
  current,
  orgSlug,
  periodId,
}: {
  current: "hours" | "pay";
  orgSlug: string;
  periodId: string;
}) {
  const base = `/${orgSlug}/payroll`;
  return (
    <nav aria-label="Pay period" className="flex flex-wrap gap-x-4">
      <Link className={LINK_CLASS} href={base as Route}>
        All pay periods
      </Link>
      <Link
        aria-current={current === "hours" ? "page" : undefined}
        className={LINK_CLASS}
        href={`${base}/${periodId}` as Route}
      >
        Hours
      </Link>
      <Link
        aria-current={current === "pay" ? "page" : undefined}
        className={LINK_CLASS}
        href={`${base}/${periodId}/pay` as Route}
      >
        Pay and payslips
      </Link>
    </nav>
  );
}

export function PeriodSummary({ detail }: { detail: PayPeriodDetail }) {
  const { period } = detail;
  const status = PERIOD_STATUS[period.status];
  const moments = [
    ["Worked out", dayOf(period.computed_at)],
    ["Sent for approval", dayOf(period.submitted_at)],
    ["Approved", dayOf(period.approved_at)],
    ["Exported", dayOf(period.exported_at)],
    ["Closed", dayOf(period.closed_at)],
  ].filter(([, day]) => day);
  return (
    <section aria-labelledby="period-heading" className="space-y-2">
      <h2 className="text-lg font-semibold" id="period-heading">
        {periodName(period)}
      </h2>
      <p className="text-muted-foreground text-sm">{period.calendar_name}</p>
      <Badge variant={status.variant}>{status.label}</Badge>
      <p className="text-sm">
        {detail.employee_count}{" "}
        {detail.employee_count === 1 ? "person" : "people"}, {detail.line_count}{" "}
        {detail.line_count === 1 ? "line" : "lines"}. Only the departments you
        may read are counted.
      </p>
      {moments.length > 0 ? (
        <p className="text-muted-foreground text-sm">
          {moments.map(([what, day]) => `${what} ${day}`).join(" · ")}
        </p>
      ) : null}
    </section>
  );
}

/** What this person may do now with the period; the API named the actions. */
export function PeriodActions({
  detail,
  fileAddress,
  period,
}: {
  detail: PayPeriodDetail;
  fileAddress: string;
  period: PeriodRef;
}) {
  const allowed = new Set(detail.allowed_actions);
  const needsReviewer =
    (detail.review_blocked_by_caller || detail.prepared_by_caller) &&
    detail.period.status === "IN_REVIEW";
  const any = [
    "compute",
    "submit",
    "approve",
    "return",
    "export",
    "close",
  ].some((action) => allowed.has(action));
  if (!(any || needsReviewer)) {
    return null;
  }
  return (
    <PayrollSection id="next-heading" title="Next step">
      <div className="space-y-6">
        {needsReviewer ? (
          <p className="text-sm">Someone else must approve this period.</p>
        ) : null}
        {allowed.has("compute") ? (
          <PeriodChangeForm
            change="compute"
            label="Work out the hours"
            period={period}
            quiet
          >
            Counts the approved attendance again, and corrects earlier periods
            whose attendance changed. Lines entered by hand stay.
          </PeriodChangeForm>
        ) : null}
        {allowed.has("submit") ? (
          <div className="space-y-2">
            {detail.warnings?.length ? (
              <ul aria-label="Pay warnings" className="list-disc pl-5 text-sm">
                {detail.warnings.map((warning) => (
                  <li key={warning}>{warning}</li>
                ))}
              </ul>
            ) : null}
            <PeriodChangeForm
              change="submit"
              label="Send for approval"
              period={period}
              warningVersion={detail.warning_version}
            >
              The hours are worked out once more and then held. You cannot
              approve a period that you worked on.
            </PeriodChangeForm>
          </div>
        ) : null}
        {allowed.has("approve") ? (
          <PeriodChangeForm
            change="approve"
            label="Approve the hours"
            period={period}
            tick="I looked at the hours and lines of this period"
          >
            An approved period is locked. A later correction goes into the next
            period.
          </PeriodChangeForm>
        ) : null}
        {allowed.has("return") ? <ReturnPeriodForm period={period} /> : null}
        {allowed.has("export") ? (
          <PayFiles fileAddress={fileAddress} files={["hours"]} />
        ) : null}
        {allowed.has("close") ? (
          <PeriodChangeForm
            change="close"
            label="Close the period"
            period={period}
            quiet
            tick="Yes, close this period"
          >
            You cannot open it again. Confirm the pay tables first: their states
            cannot be updated in a closed period.
          </PeriodChangeForm>
        ) : null}
      </div>
    </PayrollSection>
  );
}

export function PayFiles({
  fileAddress,
  files,
}: {
  /** The address before the name of the file. */
  fileAddress: string;
  files: PayFile[];
}) {
  return files.map((file) => (
    <PayFileForm
      address={`${fileAddress}/${file}`}
      key={file}
      label={PAY_FILES[file].label}
    >
      {PAY_FILES[file].description}
    </PayFileForm>
  ));
}

export function PeriodTotals({
  run,
  totals,
}: {
  run: PayRunKind;
  totals: PayItemTotal[];
}) {
  const rows = totals.filter((total) => total.run_kind === run);
  const id = `totals-${run.toLowerCase()}`;
  return (
    <PayrollSection id={id} title={RUN_LABEL[run]}>
      {rows.length === 0 ? (
        <p className="text-muted-foreground">
          {run === "REGULAR"
            ? "No hours yet. Work them out once attendance is approved."
            : "No corrections to earlier periods."}
        </p>
      ) : (
        <PayrollList label={RUN_LABEL[run]}>
          {rows.map((total) => (
            <li
              className="flex items-start justify-between gap-3 px-4 py-3 text-sm"
              key={total.pay_item_id}
            >
              <div className="min-w-0 space-y-1">
                <p className="font-medium wrap-anywhere">{total.name}</p>
                <p className="text-muted-foreground">
                  {total.line_count} {total.line_count === 1 ? "line" : "lines"}
                </p>
                {total.rule_state === "PROVISIONAL" ? (
                  <RuleStateBadge state={total.rule_state} />
                ) : null}
              </div>
              <p className="shrink-0 tabular-nums">
                {quantityWords(total.quantity, total.unit)}
              </p>
            </li>
          ))}
        </PayrollList>
      )}
    </PayrollSection>
  );
}

export function PayLines({
  canRemove,
  lines,
  page,
  period,
}: {
  canRemove: boolean;
  lines: PayLinePublic[];
  page: number;
  period: PeriodRef;
}) {
  if (lines.length === 0) {
    return (
      <p className="text-muted-foreground">
        No pay lines in the departments you may read.
      </p>
    );
  }
  return (
    <PayrollList label="Pay lines">
      {lines.map((line) => (
        <li
          className="flex flex-wrap items-start justify-between gap-3 px-4 py-3 text-sm"
          key={line.id}
        >
          <div className="min-w-0 flex-1 space-y-0.5 wrap-anywhere">
            <p className="font-medium">
              {line.employee_name}
              {line.employee_number ? ` (${line.employee_number})` : ""}
            </p>
            <p>
              {line.pay_item_name}, {quantityWords(line.quantity, line.unit)}
              {line.rule_state === "PROVISIONAL" ? " (provisional rule)" : ""}
            </p>
            <p className="text-muted-foreground">
              {[
                line.work_date ? formatRecordDate(line.work_date) : null,
                lineOrigin(line),
                line.run_kind === "ADJUSTMENT"
                  ? "corrects an earlier period"
                  : null,
              ]
                .filter(Boolean)
                .join(" · ")}
            </p>
            {line.reason ? (
              <p className="text-muted-foreground">Reason: {line.reason}</p>
            ) : null}
          </div>
          {canRemove && line.line_kind === "MANUAL" ? (
            <RemovePayLineForm
              lineId={line.id}
              page={page}
              period={period}
              what={`${line.pay_item_name} of ${line.employee_name}`}
            />
          ) : null}
        </li>
      ))}
    </PayrollList>
  );
}

type Choices = Awaited<ReturnType<typeof loadLineChoices>>;

export function AddLineSection({
  choices,
  overtimeReady,
  period,
}: {
  choices: Choices;
  overtimeReady: boolean;
  period: PeriodRef;
}) {
  return (
    <PayrollSection id="add-line-heading" title="Add a line by hand">
      <p className="text-muted-foreground text-sm">
        For call-outs and other things attendance does not count.
        {overtimeReady
          ? " Overtime that the roster counts already is refused here."
          : " Overtime is not worked out by itself yet: add approved overtime here, with a reason."}
      </p>
      {choices.ok ? (
        <AddPayLineForm
          items={choices.data.items}
          people={choices.data.people}
          period={period}
        />
      ) : (
        <PayrollReadProblem
          reason={choices.reason}
          what="The people and pay items"
        />
      )}
    </PayrollSection>
  );
}

export function PayFigures({ summary }: { summary: PaySummaryPublic }) {
  const money = (minor: number) => formatMinorAmount(minor, summary.currency);
  if (summary.employees.length === 0) {
    return (
      <p className="text-muted-foreground">
        No pay to show yet. Work out the hours first.
      </p>
    );
  }
  return (
    <PayrollList label="Pay per person">
      {summary.employees.map((row) => (
        <li className={ROW_CLASS} key={row.user_id}>
          <div className="flex items-start justify-between gap-3">
            <p className="font-medium wrap-anywhere">{row.employee_name}</p>
            <p className="shrink-0 font-medium tabular-nums">
              {money(row.net_minor)} net
            </p>
          </div>
          <p className="text-muted-foreground tabular-nums">
            {money(row.gross_minor)} gross,{" "}
            {money(row.employee_deductions_minor)} deductions. The employer adds{" "}
            {money(row.employer_contributions_minor)}.
          </p>
          {row.unpriced_line_count > 0 ? (
            <p>
              {row.unpriced_line_count}{" "}
              {row.unpriced_line_count === 1 ? "line has" : "lines have"} no
              rate, so this is not complete.
            </p>
          ) : null}
          {row.shortfall_minor > 0 ? (
            <p>
              Deductions are {money(row.shortfall_minor)} more than gross pay.
            </p>
          ) : null}
        </li>
      ))}
    </PayrollList>
  );
}

export function Blockers({ blockers }: { blockers: IssueBlocker[] }) {
  return blockers.length === 0 ? null : (
    <PayrollSection id="blockers-heading" title="Why it cannot be issued yet">
      <PayrollList label="What stops the approval for issue">
        {blockers.map((blocker) => (
          <li className={ROW_CLASS} key={blocker.message}>
            <p className="font-medium">{blocker.message}</p>
            <p className="text-muted-foreground">{blocker.who}</p>
          </li>
        ))}
      </PayrollList>
    </PayrollSection>
  );
}
