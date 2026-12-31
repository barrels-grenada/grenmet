import type { StatusReportDetails } from "@barrelsgd/api-client";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { DailyStatusForm } from "@/components/daily-status-form";
import { signingChoices } from "@/components/form-gate";
import { SELECT_CLASS } from "@/components/setup-field";
import {
  checkStatusPick,
  currentShift,
  isStatusShift,
  SHIFT_LABELS,
  STATUS_SHIFTS,
  statusPeople,
} from "@/lib/daily-status-state";
import { loadStatusStaffing } from "@/lib/hr-daily-status";
import type { QueryValue } from "@/lib/page-query";
import { first } from "@/lib/page-query";

/** The day and shift in the address, which the choice puts there. */
export interface StatusQuery {
  date?: QueryValue;
  shift?: QueryValue;
}

/**
 * The daily status report form with the people on the roster of the chosen day and shift,
 * or the choice of both. A saved report opens with its own day and shift; with others in
 * the address its people come from that roster instead.
 */
export async function dailyStatusBody({
  accessToken,
  account,
  department,
  orgSlug,
  query,
  saved,
}: {
  accessToken: string;
  account: string;
  department: { id: string; name: string };
  orgSlug: string;
  query: StatusQuery;
  saved?: StatusReportDetails;
}) {
  const report = saved?.report;
  const date = first(query.date) ?? report?.report_date ?? "";
  const shift = first(query.shift) ?? currentShift(report?.shift_code ?? "");
  const problem = checkStatusPick(date, shift);
  if (problem || !isStatusShift(shift)) {
    return (
      <PickForm
        date={date}
        problem={date || shift ? problem : null}
        shift={shift}
      />
    );
  }
  const [roster, signing] = await Promise.all([
    loadStatusStaffing(accessToken, department.id, date, shift),
    signingChoices(accessToken, department.id, account),
  ]);
  if (!roster.ok) {
    return roster.reason === "refused" ? (
      <PickForm date={date} problem={roster.message} shift={shift} />
    ) : (
      <p className="text-muted-foreground" role="alert">
        We could not load the roster for this shift just now. Refresh the page
        to try again.
      </p>
    );
  }
  const sameShift =
    report?.report_date === date && currentShift(report.shift_code) === shift;
  return (
    <>
      <details className="max-w-md text-sm">
        <summary className="flex min-h-11 w-fit cursor-pointer items-center underline underline-offset-4">
          Change the day or shift
        </summary>
        <p className="text-muted-foreground pb-3">
          Do this first: what you typed below and did not save is lost.
        </p>
        <PickForm date={date} problem={null} shift={shift} />
      </details>
      <DailyStatusForm
        {...signing}
        date={date}
        departmentName={department.name}
        // Another shift has other people, so the form starts again.
        key={`${date}-${shift}`}
        orgSlug={orgSlug}
        people={statusPeople(
          roster.staffing.entries,
          sameShift && saved ? saved.entries : []
        )}
        report={report}
        shift={shift}
      />
    </>
  );
}

function PickForm({
  date,
  problem,
  shift,
}: {
  date: string;
  problem: string | null;
  shift: string;
}) {
  return (
    <form
      aria-label="Day and shift"
      className="grid max-w-md gap-4 text-sm"
      method="get"
    >
      <label className="space-y-1" htmlFor="status-day">
        <span>Day</span>
        <input
          className={SELECT_CLASS}
          defaultValue={date}
          id="status-day"
          name="date"
          required
          type="date"
        />
      </label>
      <label className="space-y-1" htmlFor="status-shift">
        <span>Shift</span>
        <select
          className={SELECT_CLASS}
          defaultValue={isStatusShift(shift) ? shift : "M"}
          id="status-shift"
          name="shift"
        >
          {STATUS_SHIFTS.map((item) => (
            <option key={item} value={item}>
              {SHIFT_LABELS[item]}
            </option>
          ))}
        </select>
      </label>
      {problem ? <p role="alert">{problem}</p> : null}
      <Button className="min-h-11 w-fit" type="submit">
        Continue
      </Button>
    </form>
  );
}
