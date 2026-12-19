import "server-only";
import type {
  RuleViolationPublic,
  ShiftCatalogPublic,
} from "@barrelsgd/api-client";
import {
  hrBulkAssignmentsBodySchema,
  hrBulkAssignmentsStatus200Schema,
  hrListDepartmentMembersStatus200Schema,
  hrListShiftCatalogStatus200Schema,
  hrPublishPeriodStatus200Schema,
  rosterRuleWarningsErrorPublicSchema,
} from "@barrelsgd/api-client";
import { isAuthApiError } from "@barrelsgd/auth";
import { authApiFetch } from "@barrelsgd/auth/server";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

/**
 * Roster edit, publish and close (#3845). FastAPI decides every one of these:
 * `roster.manage` to edit, `roster.period.publish` to publish and
 * `roster.period.close` to close, each in the department. This app sends the
 * request and says what came back; it never decides who may.
 */
export interface RosterPerson {
  name: string;
  userId: string;
}

export type RosterEditLoad<T> =
  | { ok: true; value: T }
  /** The API refused (403, 404): the person cannot edit this roster. Expected, not reported. */
  | { ok: false; reason: "not-granted" }
  | { ok: false; reason: "unavailable" };

export type RosterChangeOutcome =
  | { ok: true }
  /** 403, 404 or 400: a reason the person can act on. Expected, not reported. */
  | { ok: false; reason: "refused"; message: string }
  /**
   * 409 with `ROSTER_RULE_WARNINGS`: saving needs a written reason, then resend.
   * `violations` are the specific warnings, to show before asking (#3869).
   */
  | {
      ok: false;
      reason: "needs-reason";
      message: string;
      violations: RuleViolationPublic[];
    }
  /** Another 409, or a 422. */
  | { ok: false; reason: "invalid"; message: string }
  | { ok: false; reason: "unavailable" };

const RULE_WARNINGS = "ROSTER_RULE_WARNINGS";

/**
 * The active shifts a person can assign. `include_inactive=true` needs
 * `roster.manage`, so a refusal also tells us this person cannot edit.
 */
export async function loadAssignableShifts(
  accessToken: string
): Promise<RosterEditLoad<ShiftCatalogPublic[]>> {
  try {
    const catalogue = await authApiFetch(
      getAuthConfig(),
      "/hr/rosters/shifts?include_inactive=true",
      { parse: (p: unknown) => hrListShiftCatalogStatus200Schema.parse(p) },
      { accessToken }
    );
    return {
      ok: true,
      value: catalogue.data.filter((shift) => shift.is_active),
    };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-roster-shifts");
    return { ok: false, reason: "unavailable" };
  }
}

/** Active members of one department, for the people picker. */
export async function loadRosterPeople(
  accessToken: string,
  departmentId: string
): Promise<RosterEditLoad<RosterPerson[]>> {
  try {
    const members = await authApiFetch(
      getAuthConfig(),
      `/hr/departments/${encodeURIComponent(departmentId)}/members`,
      {
        parse: (p: unknown) => hrListDepartmentMembersStatus200Schema.parse(p),
      },
      { accessToken }
    );
    return {
      ok: true,
      value: members.data
        .map((member) => ({
          name:
            member.full_name.trim() ||
            `${member.first_name} ${member.last_name}`.trim() ||
            member.username,
          userId: member.user_id,
        }))
        .sort((a, b) => a.name.localeCompare(b.name, "en-GB")),
    };
  } catch (error) {
    if (isAuthApiError(error) && [403, 404].includes(error.status)) {
      return { ok: false, reason: "not-granted" };
    }
    reportError(error, "hr-roster-people");
    return { ok: false, reason: "unavailable" };
  }
}

function outcomeFromError(error: unknown, source: string): RosterChangeOutcome {
  if (isAuthApiError(error)) {
    if (error.status === 409 && error.code === RULE_WARNINGS) {
      const body = rosterRuleWarningsErrorPublicSchema.safeParse(error.body);
      return {
        ok: false,
        reason: "needs-reason",
        message: error.detail,
        violations: body.success ? (body.data.violations ?? []) : [],
      };
    }
    if (error.status === 409 || error.status === 422) {
      return { ok: false, reason: "invalid", message: error.detail };
    }
    if ([400, 403, 404].includes(error.status)) {
      return { ok: false, reason: "refused", message: error.detail };
    }
  }
  // Only the failure goes to Sentry, never names or shifts.
  reportError(error, source);
  return { ok: false, reason: "unavailable" };
}

export interface AssignmentBatch {
  dates: string[];
  overrideReason: string;
  periodId: string;
  shiftCode: string;
  userIds: string[];
}

/** Put the same shift on every chosen person for every chosen day (`POST /hr/rosters/assignments/bulk`). */
export async function saveRosterAssignments(
  accessToken: string,
  batch: AssignmentBatch
): Promise<RosterChangeOutcome> {
  const parsed = hrBulkAssignmentsBodySchema.safeParse({
    roster_period_id: batch.periodId,
    assignments: batch.userIds.flatMap((userId) =>
      batch.dates.map((date) => ({
        user_id: userId,
        assignment_date: date,
        shift_code: batch.shiftCode,
      }))
    ),
    rule_override_reason: batch.overrideReason || null,
  });
  if (!parsed.success) {
    return {
      ok: false,
      reason: "invalid",
      message: "Check the people, days and shift.",
    };
  }
  try {
    await authApiFetch(
      getAuthConfig(),
      "/hr/rosters/assignments/bulk",
      { parse: (p: unknown) => hrBulkAssignmentsStatus200Schema.parse(p) },
      { accessToken, method: "POST", body: parsed.data }
    );
    return { ok: true };
  } catch (error) {
    return outcomeFromError(error, "hr-roster-save");
  }
}

/** Publish (`PATCH .../publish`) or close (`PATCH .../close`) one period. */
export async function moveRosterPeriod(
  accessToken: string,
  move: "publish" | "close",
  periodId: string,
  overrideReason: string
): Promise<RosterChangeOutcome> {
  try {
    await authApiFetch(
      getAuthConfig(),
      `/hr/rosters/periods/${encodeURIComponent(periodId)}/${move}`,
      { parse: (p: unknown) => hrPublishPeriodStatus200Schema.parse(p) },
      {
        accessToken,
        method: "PATCH",
        body:
          move === "publish" && overrideReason
            ? { rule_override_reason: overrideReason }
            : undefined,
      }
    );
    return { ok: true };
  } catch (error) {
    return outcomeFromError(error, `hr-roster-${move}`);
  }
}
