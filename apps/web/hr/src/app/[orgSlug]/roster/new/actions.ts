"use server";

import type { RosterPeriodPublic } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import {
  checkRosterFile,
  createRosterMonth,
  importRosterFile,
} from "@/lib/hr-roster-new";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { hrefWith } from "@/lib/page-query";
import type { RosterImportState, RosterMonth } from "@/lib/roster-month";
import {
  ROSTER_FILE_LIMIT_BYTES,
  ROSTER_FILE_TOO_LARGE,
  rosterMonth,
} from "@/lib/roster-month";
import { keepRules, ruleReasonProblem } from "@/lib/rule-write";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot make a roster for this department.";
const NOT_CHECKED = "We could not check this just now. Try again.";

type Opened =
  | {
      ok: true;
      accessToken: string;
      departmentId: string;
      month: RosterMonth;
      periods: RosterPeriodPublic[];
      slug: string;
    }
  | { ok: false; state: SetupFormState };

/**
 * The department and the month of a form: the department must be one of this
 * organisation's, and the person must be allowed to change its roster. The API checks
 * both again.
 */
async function openMonth(data: FormData): Promise<Opened> {
  const opened = await openAction(
    formText(data, "org_slug"),
    "roster",
    data,
    NO_ACCESS
  );
  if (!opened.ok) {
    return opened;
  }
  const { accessToken, organisation } = opened;
  const month = rosterMonth(formText(data, "month"));
  if (!month) {
    return { ok: false, state: refused("Choose the month.") };
  }
  const departmentId = formText(data, "department_id");
  const departments = await loadRosterDepartments(accessToken, organisation.id);
  if (!departments.ok && departments.reason === "unavailable") {
    return { ok: false, state: refused(NOT_CHECKED) };
  }
  if (
    !(
      departments.ok &&
      departments.value.some((item) => item.id === departmentId)
    )
  ) {
    return { ok: false, state: refused(NO_ACCESS) };
  }
  const periods = await loadRosterPeriods(accessToken, departmentId);
  if (!periods.ok && periods.reason === "unavailable") {
    return { ok: false, state: refused(NOT_CHECKED) };
  }
  return periods.ok && periods.value.callerActions.includes("edit")
    ? {
        accessToken,
        departmentId,
        month,
        ok: true,
        periods: periods.value.periods,
        slug: organisation.slug,
      }
    : { ok: false, state: refused(NO_ACCESS) };
}

function openRoster(
  { departmentId, slug }: Extract<Opened, { ok: true }>,
  periodId: string,
  done: "created" | "held" | "imported" | "published"
): never {
  const path = `/${slug}/roster`;
  revalidatePath(path);
  return redirect(
    hrefWith(path, { department: departmentId, done, period: periodId })
  );
}

/** Start an empty draft roster for one month. */
export async function createRosterMonthAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openMonth(data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, departmentId, month, periods } = opened;
  // The API takes a second roster for the same days, so a second press stops here.
  if (
    periods.some(
      (item) => item.period_start <= month.end && item.period_end >= month.start
    )
  ) {
    return refused(`There is already a roster with days in ${month.label}.`);
  }
  const outcome = await createRosterMonth(accessToken, departmentId, month);
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "roster"));
  }
  return openRoster(opened, outcome.value.id, "created");
}

async function readFile(
  data: FormData
): Promise<{ csv: string; name: string } | string> {
  const file = data.get("file");
  if (!(file instanceof File) || file.size === 0) {
    return "Choose the roster file.";
  }
  if (file.size > ROSTER_FILE_LIMIT_BYTES) {
    return ROSTER_FILE_TOO_LARGE;
  }
  return { csv: await file.text(), name: file.name };
}

/**
 * Check a roster file (`intent` "check"), or import it. The API matches the names with
 * the people of the department and imports nothing while a name or a code is unknown.
 */
export async function importRosterAction(
  previous: RosterImportState,
  data: FormData
): Promise<RosterImportState> {
  const publish = data.get("publish") === "on";
  const kept = { month: formText(data, "month"), publish };
  const opened = await openMonth(data);
  if (!opened.ok) {
    return {
      ...keepRules(previous, opened.state),
      ...kept,
      preview: previous.preview,
    };
  }
  const { accessToken, departmentId, month } = opened;
  const file = await readFile(data);
  if (typeof file === "string") {
    return { ...refused(file), ...kept };
  }
  const body = {
    csv_text: file.csv,
    department_id: departmentId,
    file_name: file.name,
    period_end: month.end,
    period_start: month.start,
    publish,
  };
  if (data.get("intent") === "check") {
    const checked = await checkRosterFile(accessToken, body);
    return checked.ok
      ? {
          ...kept,
          message: checked.value.can_import
            ? "This file can be imported. Nothing is saved yet."
            : "This file cannot be imported yet. Repair what is listed and check it again.",
          preview: checked.value,
          // The form keeps the file only while nothing is done.
          status: "idle",
        }
      : { ...refused(writeFailureMessage(checked, "roster file")), ...kept };
  }
  const again = { ...kept, preview: previous.preview };
  const reason = formText(data, "rule_reason");
  const problem = ruleReasonProblem(reason, previous);
  if (problem) {
    return { ...problem, ...again };
  }
  const outcome = await importRosterFile(accessToken, {
    ...body,
    rule_override_reason: reason || null,
  });
  if (!outcome.ok) {
    return {
      ...keepRules(
        previous,
        refused(
          outcome.reason === "unavailable"
            ? "We could not tell whether the roster was imported. Look at the roster before you try again."
            : writeFailureMessage(outcome, "roster file")
        )
      ),
      ...again,
    };
  }
  const { result, rules } = outcome.value;
  if (!result) {
    return {
      ...refused(
        "This roster is published, and the file breaks the rules below. Nothing is saved. To import it all the same, give a reason."
      ),
      ...again,
      rules,
    };
  }
  let done: "held" | "imported" | "published" = "imported";
  if (result.published) {
    done = "published";
  } else if (publish && (result.rule_warning_count ?? 0) > 0) {
    done = "held";
  }
  return openRoster(opened, result.roster_period_id, done);
}
