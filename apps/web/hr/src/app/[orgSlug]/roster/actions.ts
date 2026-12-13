"use server";

import type { RosterPeriodPublic } from "@barrelsgd/api-client";
import { revalidatePath } from "next/cache";
import { loadRosterDepartments, loadRosterPeriods } from "@/lib/hr-roster";
import {
  moveRosterPeriod,
  type RosterChangeOutcome,
  saveRosterAssignments,
} from "@/lib/hr-roster-edit";
import { resolveOrganisationAccess } from "@/lib/organisation-access";
import type { RosterEditState } from "@/lib/roster-edit-state";
import { eachDate } from "@/lib/roster-format";
import { requireSession } from "@/lib/session";

const NO_ACCESS = "You cannot change this roster.";
const UNAVAILABLE = "We could not save the roster just now. Try again.";
const DATE = /^\d{4}-\d{2}-\d{2}$/u;

function text(data: FormData, key: string): string {
  const value = data.get(key);
  return typeof value === "string" ? value.trim() : "";
}

/**
 * The period to change, found again from the person's own lists: the slug
 * must be one of their organisations, the department one they may see in it,
 * and the period one of that department's. Nothing from the form is trusted.
 */
async function findPeriod(
  accessToken: string,
  orgSlug: string,
  departmentId: string,
  periodId: string
): Promise<RosterPeriodPublic | null> {
  const access = await resolveOrganisationAccess(accessToken, orgSlug);
  if (access.state !== "granted") {
    return null;
  }
  const departments = await loadRosterDepartments(
    accessToken,
    access.organisation.id
  );
  if (
    !(
      departments.ok &&
      departments.value.some((department) => department.id === departmentId)
    )
  ) {
    return null;
  }
  const periods = await loadRosterPeriods(accessToken, departmentId);
  if (!periods.ok) {
    return null;
  }
  return periods.value.find((period) => period.id === periodId) ?? null;
}

function stateFrom(
  outcome: RosterChangeOutcome,
  done: string
): RosterEditState {
  if (outcome.ok) {
    return { status: "done", message: done };
  }
  if (outcome.reason === "unavailable") {
    return { status: "error", message: UNAVAILABLE };
  }
  if (outcome.reason === "needs-reason") {
    return { status: "needs-reason", message: outcome.message };
  }
  return { status: "error", message: outcome.message };
}

/** Put one shift on the chosen people for the chosen days (`roster.manage`, checked by FastAPI). */
export async function saveAssignmentsAction(
  scope: { departmentId: string; orgSlug: string; periodId: string },
  _previous: RosterEditState,
  data: FormData
): Promise<RosterEditState> {
  const { departmentId, orgSlug, periodId } = scope;
  const session = await requireSession(`/${orgSlug}/roster`);
  const period = await findPeriod(
    session.accessToken,
    orgSlug,
    departmentId,
    periodId
  );
  if (!period?.allowed_actions?.includes("edit")) {
    return { status: "error", message: NO_ACCESS };
  }
  const userIds = data
    .getAll("people")
    .filter((value): value is string => typeof value === "string" && !!value);
  const from = text(data, "from");
  const to = text(data, "to") || from;
  const shiftCode = text(data, "shift");
  if (!(userIds.length && shiftCode && DATE.test(from) && DATE.test(to))) {
    return {
      status: "error",
      message: "Choose at least one person, a shift and the days.",
    };
  }
  if (to < from || from < period.period_start || to > period.period_end) {
    return {
      status: "error",
      message: `Choose days from ${period.period_start} to ${period.period_end}, with the last day not before the first.`,
    };
  }
  const outcome = await saveRosterAssignments(session.accessToken, {
    dates: eachDate(from, to),
    overrideReason: text(data, "reason"),
    periodId: period.id,
    shiftCode,
    userIds,
  });
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/roster`);
  }
  return stateFrom(outcome, "Roster saved.");
}

/**
 * Publish or close a period. Each has its own key in FastAPI
 * (`roster.period.publish`, `roster.period.close`), separate from editing.
 */
export async function movePeriodAction(
  scope: {
    departmentId: string;
    move: "publish" | "close";
    orgSlug: string;
    periodId: string;
  },
  _previous: RosterEditState,
  data: FormData
): Promise<RosterEditState> {
  const { departmentId, move, orgSlug, periodId } = scope;
  const session = await requireSession(`/${orgSlug}/roster`);
  const period = await findPeriod(
    session.accessToken,
    orgSlug,
    departmentId,
    periodId
  );
  if (!period?.allowed_actions?.includes(move)) {
    return { status: "error", message: NO_ACCESS };
  }
  const outcome = await moveRosterPeriod(
    session.accessToken,
    move,
    period.id,
    text(data, "reason")
  );
  if (outcome.ok) {
    revalidatePath(`/${orgSlug}/roster`);
  }
  return stateFrom(
    outcome,
    move === "publish"
      ? "Roster published. Staff on it are told."
      : "Roster closed."
  );
}
