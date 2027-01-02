"use server";

import type { PayFrequency } from "@barrelsgd/api-client";
import { payFrequency } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { loadPayPeriod } from "@/lib/hr-payroll-period";
import type { PeriodChange } from "@/lib/hr-payroll-work";
import {
  addPayLine,
  changePayPeriod,
  createPayCalendar,
  isPeriodChange,
  loadPayCalendars,
  openPayPeriod,
  payFailure,
  removePayLine,
  returnPayPeriod,
  wantsCode,
} from "@/lib/hr-payroll-work";
import type { WriteOutcome } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { hrefWith, isUuid } from "@/lib/page-query";
import { CONFIRM_AGAIN, confirmTyped } from "@/lib/pay-confirm";
import type { PeriodDone } from "@/lib/pay-period-shared";
import type { SetupFormState } from "@/lib/setup-form-state";

const NO_ACCESS = "You cannot change payroll in this organisation.";
const NOT_CHECKED = "We could not check this just now. Try again.";
const GONE = "This pay period is not here, or it is not open to you.";
const MOVED_ON =
  "Not done: this pay period has changed since you opened the page. Load the page again and look at it once more.";
const SLOW =
  "We got no answer in time, so it may be done already. Load the page again before you press the button once more.";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;
const QUANTITY = /^\d{1,6}(?:\.\d{1,2})?$/u;
const REASON_MIN = 3;
const REASON_MAX = 500;
const NAME_MIN = 2;
const NAME_MAX = 120;

/** Changes that lock something, and so ask for a tick first. */
const TICKS: Partial<Record<PeriodChange, string>> = {
  approve: "Tick that you looked at the hours before you approve them.",
  close: "Tick that you want to close the period.",
  issue: "Tick that you looked at the pay before you approve it.",
};

function openPayroll(data: FormData) {
  return openAction(formText(data, "org_slug"), "payroll", data, NO_ACCESS);
}

type OpenedPeriod =
  | { ok: true; path: string; periodId: string; token: string }
  | { ok: false; state: SetupFormState };

/**
 * The pay period of a form: it must be one of this organisation's, and not have been sent
 * for approval again since the page was read, so that nobody approves hours they have not
 * seen. The API decides the rest. `wrong` is what is wrong with the fields, told only once
 * the account of the page is checked.
 */
async function openPeriod(
  data: FormData,
  wrong: string | null
): Promise<OpenedPeriod> {
  const opened = await openPayroll(data);
  if (!opened.ok) {
    return opened;
  }
  if (wrong) {
    return { ok: false, state: refused(wrong) };
  }
  const { accessToken, organisation } = opened;
  const periodId = formText(data, "period_id");
  if (!isUuid(periodId)) {
    return { ok: false, state: refused(GONE) };
  }
  const load = await loadPayPeriod(accessToken, organisation.id, periodId);
  if (!load.ok) {
    return {
      ok: false,
      state: refused(load.reason === "not-granted" ? GONE : NOT_CHECKED),
    };
  }
  if (formText(data, "sent_at") !== (load.detail.period.submitted_at ?? "")) {
    return { ok: false, state: refused(MOVED_ON) };
  }
  return {
    ok: true,
    path: `/${organisation.slug}/payroll/${periodId}`,
    periodId,
    token: accessToken,
  };
}

/** Back to the page with a sentence: after most changes the form itself is gone. */
function finish(path: string, done: PeriodDone, page?: string): never {
  revalidatePath(path);
  return redirect(
    hrefWith(path, { done, page: page === "1" ? undefined : page })
  );
}

function failed(
  outcome: Exclude<WriteOutcome<unknown>, { ok: true }>,
  noun: string
): SetupFormState {
  return refused(payFailure(outcome, noun));
}

export async function createPayCalendarAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPayroll(data);
  if (!opened.ok) {
    return opened.state;
  }
  const name = formText(data, "name");
  if (name.length < NAME_MIN || name.length > NAME_MAX) {
    return refused("Give the calendar a name of 2 to 120 characters.");
  }
  const department = formText(data, "department_id");
  if (!department) {
    return refused("Choose the department that approves payroll.");
  }
  const frequency = formText(data, "frequency");
  if (frequency && !Object.hasOwn(payFrequency, frequency)) {
    return refused("Choose how often people are paid.");
  }
  const anchor = formText(data, "anchor_date");
  if (anchor ? !DAY.test(anchor) : frequency === "FORTNIGHTLY") {
    return refused("Give the first day of one pay fortnight.");
  }
  const outcome = await createPayCalendar(opened.accessToken, {
    anchor_date: anchor || null,
    approval_department_id: department,
    frequency: (frequency || null) as PayFrequency | null,
    name,
    organisation_id: opened.organisation.id,
  });
  if (!outcome.ok) {
    return failed(outcome, "pay calendar");
  }
  const path = `/${opened.organisation.slug}/payroll`;
  revalidatePath(path);
  return redirect(hrefWith(path, { done: "calendar" }));
}

export async function openPayPeriodAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPayroll(data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, organisation } = opened;
  const start = formText(data, "start_date");
  if (!DAY.test(start)) {
    return refused("Give the first day of the period.");
  }
  const calendars = await loadPayCalendars(accessToken, organisation.id);
  if (!calendars.ok) {
    return refused(
      calendars.reason === "unavailable" ? NOT_CHECKED : NO_ACCESS
    );
  }
  const calendarId = formText(data, "calendar_id");
  if (!calendars.data.data.some((item) => item.id === calendarId)) {
    return refused("Choose a pay calendar of this organisation.");
  }
  const outcome = await openPayPeriod(accessToken, calendarId, start);
  if (!outcome.ok) {
    return failed(outcome, "pay period");
  }
  revalidatePath(`/${organisation.slug}/payroll`);
  return redirect(
    hrefWith(`/${organisation.slug}/payroll/${outcome.value.id}`, {
      done: "opened",
    })
  );
}

/** Everything about a period that needs no more than a button and perhaps a tick. */
export async function changePayPeriodAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const change = formText(data, "change");
  const tick =
    isPeriodChange(change) && !data.has("sure") ? TICKS[change] : null;
  const opened = await openPeriod(data, tick ?? null);
  if (!opened.ok) {
    return opened.state;
  }
  if (!isPeriodChange(change)) {
    return refused("Choose what to do.");
  }
  const workflowInstanceId = formText(data, "workflow_instance_id");
  if (change === "approve" && !isUuid(workflowInstanceId)) {
    return refused(MOVED_ON);
  }
  const unconfirmed = await confirmTyped(opened.token, data);
  if (unconfirmed) {
    return unconfirmed;
  }
  const warningVersion = data.has("warnings_checked")
    ? formText(data, "warning_version")
    : "";
  const outcome = await changePayPeriod(
    opened.token,
    opened.periodId,
    change,
    change === "approve" ? workflowInstanceId : warningVersion
  );
  if (wantsCode(outcome)) {
    return CONFIRM_AGAIN;
  }
  if (!outcome.ok) {
    return outcome.reason === "unavailable"
      ? refused(SLOW)
      : failed(outcome, "pay period");
  }
  const onPay = change === "issue" || change === "refresh";
  return finish(onPay ? `${opened.path}/pay` : opened.path, change);
}

export async function returnPayPeriodAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const comments = formText(data, "comments");
  const opened = await openPeriod(
    data,
    comments.length < REASON_MIN || comments.length > REASON_MAX
      ? "Tell the preparer why, in 3 to 500 characters."
      : null
  );
  if (!opened.ok) {
    return opened.state;
  }
  const workflowInstanceId = formText(data, "workflow_instance_id");
  if (!isUuid(workflowInstanceId)) {
    return refused(MOVED_ON);
  }
  const outcome = await returnPayPeriod(
    opened.token,
    opened.periodId,
    comments,
    workflowInstanceId
  );
  return outcome.ok
    ? finish(opened.path, "return")
    : failed(outcome, "pay period");
}

function lineProblem(data: FormData): string | null {
  if (
    !(
      isUuid(formText(data, "user_id")) && isUuid(formText(data, "pay_item_id"))
    )
  ) {
    return "Choose the person and the pay item.";
  }
  const quantity = formText(data, "quantity");
  if (!QUANTITY.test(quantity) || Number(quantity) === 0) {
    return "Give a quantity above zero, with at most two decimals.";
  }
  const day = formText(data, "work_date");
  if (day && !DAY.test(day)) {
    return "Give the date as a day, or leave it empty.";
  }
  const { length } = formText(data, "reason");
  return length < REASON_MIN || length > REASON_MAX
    ? "Give a reason of 3 to 500 characters."
    : null;
}

export async function addPayLineAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const opened = await openPeriod(data, lineProblem(data));
  if (!opened.ok) {
    return opened.state;
  }
  const outcome = await addPayLine(opened.token, opened.periodId, {
    pay_item_id: formText(data, "pay_item_id"),
    quantity: formText(data, "quantity"),
    reason: formText(data, "reason"),
    user_id: formText(data, "user_id"),
    work_date: formText(data, "work_date") || null,
  });
  if (!outcome.ok) {
    return outcome.reason === "unavailable"
      ? refused(SLOW)
      : failed(outcome, "pay line");
  }
  revalidatePath(opened.path);
  return { message: "The line is added.", status: "done" };
}

export async function removePayLineAction(
  _previous: SetupFormState,
  data: FormData
): Promise<SetupFormState> {
  const lineId = formText(data, "line_id");
  const opened = await openPeriod(
    data,
    isUuid(lineId) ? null : "This line is not here any more."
  );
  if (!opened.ok) {
    return opened.state;
  }
  const outcome = await removePayLine(opened.token, opened.periodId, lineId);
  return outcome.ok
    ? finish(opened.path, "removed", formText(data, "page"))
    : failed(outcome, "pay line");
}
