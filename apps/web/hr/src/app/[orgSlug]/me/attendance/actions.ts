"use server";

import type { AttendanceShiftPublic } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import type { RuleState } from "@/components/rule-reason";
import { BREAK_MAX, isLocked, REMARKS_MAX } from "@/lib/attendance-shared";
import { addDays, fieldMoment, isDay, localField } from "@/lib/grenada-week";
import {
  loadMyWeek,
  proposeCorrection,
  saveAttendance,
  submitAttendance,
} from "@/lib/hr-attendance";
import { writeFailureMessage } from "@/lib/hr-setup-write";
import { formText, openAction, refused } from "@/lib/organisation-action";
import { keepRules, ruleReasonProblem } from "@/lib/rule-write";

const NO_ACCESS = "You cannot record attendance in this organisation.";
const UNAVAILABLE = "We could not check this just now. Try again.";
const NOT_FOUND =
  "This shift is no longer on your published roster. Refresh the page.";
const RULES =
  "This breaks the roster rules below. You can still send it when you give a reason.";

interface Opened {
  accessToken: string;
  ok: true;
  shift: AttendanceShiftPublic;
}

/** The shift that the form names, read again from the person's own week. */
async function openShift(
  orgSlug: string,
  data: FormData
): Promise<Opened | { ok: false; state: RuleState }> {
  const opened = await openAction(orgSlug, "me/attendance", data, NO_ACCESS);
  if (!opened.ok) {
    return opened;
  }
  const day = formText(data, "shift_date");
  if (!isDay(day)) {
    return { ok: false, state: refused(NOT_FOUND) };
  }
  const week = await loadMyWeek(opened.accessToken, day);
  if (!week.ok) {
    return {
      ok: false,
      state: refused(week.reason === "unavailable" ? UNAVAILABLE : NO_ACCESS),
    };
  }
  const id = formText(data, "roster_assignment_id");
  const shift = week.value.shifts.find(
    (item) => item.roster_assignment_id === id
  );
  return shift
    ? { ok: true, accessToken: opened.accessToken, shift }
    : { ok: false, state: refused(NOT_FOUND) };
}

interface Times {
  arrivedAt: string;
  breakMinutes: number;
  departedAt: string | null;
}

/** The typed times, or what is wrong with them. A shift ends within a day and a half. */
function readTimes(
  data: FormData,
  { arrival, departure }: { arrival: string; departure: string }
): { ok: true; times: Times } | { ok: false; problem: string } {
  const arrivedAt = fieldMoment(arrival);
  const departedAt = departure ? fieldMoment(departure) : null;
  if (!arrivedAt) {
    return { ok: false, problem: "Give the day and time you arrived." };
  }
  if (departure && !departedAt) {
    return { ok: false, problem: "Check the day and time you left." };
  }
  if (departedAt && departedAt <= arrivedAt) {
    return { ok: false, problem: "You left before you arrived. Check both." };
  }
  if (
    departedAt &&
    departedAt.slice(0, 10) > addDays(arrival.slice(0, 10), 1)
  ) {
    return {
      ok: false,
      problem: "That is more than a day later. Check the day you left.",
    };
  }
  const breakMinutes = Number(formText(data, "break_minutes") || "0");
  return Number.isInteger(breakMinutes) &&
    breakMinutes >= 0 &&
    breakMinutes <= BREAK_MAX
    ? { ok: true, times: { arrivedAt, breakMinutes, departedAt } }
    : { ok: false, problem: "Give the break in whole minutes." };
}

/** The revision the page showed. The API refuses an older one, so nothing is overwritten. */
function shownRevision(data: FormData): number | null {
  const revision = Number(formText(data, "revision") || "0");
  return Number.isInteger(revision) && revision >= 0 ? revision : null;
}

/**
 * Save the times of one shift, mark the arrival or departure as now, or save and send
 * the shift to the supervisor. The API checks the shift, the revision and the roster
 * rules; a shift that breaks one is saved and comes back with the rules, not sent.
 */
export async function recordAttendanceAction(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  return keepRules(previous, await recordAttendance(orgSlug, previous, data));
}

async function recordAttendance(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  const opened = await openShift(orgSlug, data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, shift } = opened;
  const step = formText(data, "step");
  const now = localField(new Date().toISOString());
  const arrival = step === "arrive" ? now : formText(data, "arrived_at");
  const departure = step === "leave" ? now : formText(data, "departed_at");
  const read = readTimes(data, { arrival, departure });
  if (!read.ok) {
    return refused(read.problem);
  }
  const send = step === "send";
  if (send && !read.times.departedAt) {
    return refused("Give the day and time you left before you send the shift.");
  }
  const remarks = formText(data, "notes");
  const revision = shownRevision(data);
  if (remarks.length > REMARKS_MAX || revision === null) {
    return refused(`Keep the remarks to ${REMARKS_MAX} characters.`);
  }
  const ruleReason = send ? formText(data, "rule_reason") : "";
  const problem = ruleReasonProblem(ruleReason, previous);
  if (problem) {
    return problem;
  }
  const saved = await saveAttendance(accessToken, {
    arrived_at: read.times.arrivedAt,
    break_minutes: read.times.breakMinutes,
    departed_at: read.times.departedAt,
    expected_revision: revision,
    notes: remarks || null,
    roster_assignment_id: shift.roster_assignment_id,
  });
  if (!saved.ok) {
    return refused(writeFailureMessage(saved, "shift"));
  }
  revalidatePath(`/${orgSlug}/me/attendance`);
  if (!send) {
    return { message: "Saved. It is not sent yet.", status: "done" };
  }
  const { attendance_id: id, revision: current } = saved.value;
  if (!id) {
    return refused(UNAVAILABLE);
  }
  const sent = await submitAttendance(
    accessToken,
    id,
    current ?? 1,
    ruleReason
  );
  if (!sent.ok) {
    return refused(
      `Your times are saved, but the shift is not sent. ${writeFailureMessage(sent, "shift")}`
    );
  }
  return sent.value.rules.length > 0
    ? {
        message: `Your times are saved, but the shift is not sent yet. ${RULES}`,
        rules: sent.value.rules,
        status: "error",
      }
    : { message: "Sent to your supervisor.", status: "done" };
}

/** Ask the supervisor to change the times of a shift that was sent already. */
export async function correctAttendanceAction(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  return keepRules(previous, await correctAttendance(orgSlug, previous, data));
}

async function correctAttendance(
  orgSlug: string,
  previous: RuleState,
  data: FormData
): Promise<RuleState> {
  const opened = await openShift(orgSlug, data);
  if (!opened.ok) {
    return opened.state;
  }
  const { accessToken, shift } = opened;
  if (!(shift.attendance_id && isLocked(shift))) {
    return refused("This shift can be changed directly. Refresh the page.");
  }
  const read = readTimes(data, {
    arrival: formText(data, "arrived_at"),
    departure: formText(data, "departed_at"),
  });
  if (!read.ok) {
    return refused(read.problem);
  }
  const { arrivedAt, breakMinutes, departedAt } = read.times;
  if (!departedAt) {
    return refused("Give the day and time you left.");
  }
  const reason = formText(data, "reason");
  const revision = shownRevision(data);
  if (!reason || reason.length > REMARKS_MAX || revision === null) {
    return refused(
      `Say why the times are wrong, in at most ${REMARKS_MAX} characters.`
    );
  }
  const ruleReason = formText(data, "rule_reason");
  const problem = ruleReasonProblem(ruleReason, previous);
  if (problem) {
    return problem;
  }
  const outcome = await proposeCorrection(accessToken, shift.attendance_id, {
    arrived_at: arrivedAt,
    break_minutes: breakMinutes,
    departed_at: departedAt,
    expected_revision: revision,
    reason,
    roster_assignment_id: shift.roster_assignment_id,
    rule_override_reason: ruleReason || null,
  });
  if (!outcome.ok) {
    return refused(writeFailureMessage(outcome, "correction"));
  }
  if (outcome.value.rules.length > 0) {
    return {
      message: `Nothing is sent yet. ${RULES}`,
      rules: outcome.value.rules,
      status: "error",
    };
  }
  revalidatePath(`/${orgSlug}/me/attendance`);
  return {
    message:
      "Correction sent to your supervisor. The recorded times stay until it is approved.",
    status: "done",
  };
}
