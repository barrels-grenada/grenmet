// The cleaner's own calls (`/janitorial/me/*`): today's shifts and visits,
// starting and finishing a visit, and reporting a problem. Every answer must
// match the generated schema before a screen shows it. Photos are in
// `photo-upload.ts`.

import type {
  CleanerClockIn,
  CleanerProblem,
  CleanerProblemPropertiesCategoryEnum,
  CleanerShift,
  CleanerVisit,
} from "@barrelsgd/api-client";
import {
  janitorialClockIn,
  janitorialClockInResponseSchema,
  janitorialCompleteVisit,
  janitorialCompleteVisitResponseSchema,
  janitorialListMyProblems,
  janitorialListMyProblemsResponseSchema,
  janitorialListMyShifts,
  janitorialListMyShiftsResponseSchema,
  janitorialListMyVisits,
  janitorialListMyVisitsResponseSchema,
  janitorialReportProblem,
  janitorialReportProblemResponseSchema,
  janitorialStartVisit,
  janitorialStartVisitResponseSchema,
} from "@barrelsgd/api-client";
import type { SessionCaller } from "@barrelsgd/pwa-kit/lib/owner-call";
import type { Outcome } from "@/lib/problems";
import {
  detailOf,
  failed,
  invalidResponse,
  isHttpError,
  problemOf,
} from "@/lib/problems";

const REQUEST_TIMEOUT_MS = 15_000;

export interface TodayData {
  readonly shifts: readonly CleanerShift[];
  readonly visits: readonly CleanerVisit[];
}

function signal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

/** Grenada is UTC-4 all year (no daylight saving); the API judges shifts in its time. */
const GRENADA_OFFSET_MS = 4 * 60 * 60 * 1000;
const MINUTE_MS = 60_000;
const DAY_MINUTES = 24 * 60;
// The API's window for a shift being on: 15 minutes before the start to 30 after the end.
const GRACE_BEFORE_MINUTES = 15;
const GRACE_AFTER_MINUTES = 30;

function isoDate(epochMs: number): string {
  return new Date(epochMs).toISOString().slice(0, 10);
}

/** Grenada's calendar date as YYYY-MM-DD, and the day before it. */
export function grenadaDates(now: Date): { today: string; yesterday: string } {
  const local = now.getTime() - GRENADA_OFFSET_MS;
  return {
    today: isoDate(local),
    yesterday: isoDate(local - DAY_MINUTES * MINUTE_MS),
  };
}

function clockMinutes(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/** Whether the API counts this shift as on now (the same window as a visit). */
export function shiftIsOn(shift: CleanerShift, now: Date): boolean {
  const day = Date.parse(`${shift.workDate}T00:00:00Z`) / MINUTE_MS;
  const start = day + clockMinutes(shift.startsAt);
  let end = day + clockMinutes(shift.endsAt);
  if (clockMinutes(shift.endsAt) <= clockMinutes(shift.startsAt)) {
    end += DAY_MINUTES;
  }
  const current = Math.floor((now.getTime() - GRENADA_OFFSET_MS) / MINUTE_MS);
  return (
    start - GRACE_BEFORE_MINUTES <= current &&
    current <= end + GRACE_AFTER_MINUTES
  );
}

/**
 * Today's shifts, plus yesterday's while the API still counts them as on (an
 * overnight shift after midnight) or while a visit on them is still open.
 */
export function relevantShifts(
  shifts: readonly CleanerShift[],
  visits: readonly CleanerVisit[],
  now: Date
): CleanerShift[] {
  const { today } = grenadaDates(now);
  return shifts.filter(
    (shift) =>
      shift.workDate === today ||
      shiftIsOn(shift, now) ||
      visits.some(
        (visit) => visit.shiftAssignmentId === shift.id && !visit.completedAt
      )
  );
}

/** Today's and yesterday's shifts with their areas (filtered to what is relevant), and today's visits. */
export async function loadToday(
  session: SessionCaller,
  now: Date
): Promise<Outcome<TodayData>> {
  const { today, yesterday } = grenadaDates(now);
  try {
    const [shifts, visits] = await Promise.all([
      session.call(async () => {
        const response = await janitorialListMyShifts({
          query: { from: yesterday, to: today },
          signal: signal(),
        });
        return response.data;
      }),
      session.call(async () => {
        const response = await janitorialListMyVisits({ signal: signal() });
        return response.data;
      }),
    ]);
    const parsedShifts = janitorialListMyShiftsResponseSchema.safeParse(shifts);
    const parsedVisits = janitorialListMyVisitsResponseSchema.safeParse(visits);
    if (!(parsedShifts.success && parsedVisits.success)) {
      throw invalidResponse();
    }
    return {
      ok: true,
      value: {
        shifts: relevantShifts(parsedShifts.data, parsedVisits.data, now),
        visits: parsedVisits.data,
      },
    };
  } catch (error) {
    return failed(error, "janitor-today");
  }
}

/** The server's wording for a scan or report more than 12 hours old (`SCAN_TOO_OLD`). */
const TOO_OLD = "too old";

/** What a refused scan means for a cleaner, by the server's status. */
function scanProblem(error: unknown, area: string) {
  if (isHttpError(error)) {
    if (error.status === 422) {
      return detailOf(error.data).includes(TOO_OLD)
        ? ({ kind: "scan-too-old" } as const)
        : ({ kind: "label-unknown" } as const);
    }
    if (error.status === 403) {
      return { kind: "not-on-shift" } as const;
    }
    if (error.status === 409) {
      return { kind: "visit-open" } as const;
    }
  }
  return problemOf(error, area);
}

/** What a refused report means: 403 is not on shift; a bad report is not a bad label. */
function reportFailure(error: unknown) {
  if (isHttpError(error)) {
    if (error.status === 403) {
      return { kind: "not-on-shift" } as const;
    }
    if (error.status === 422 && detailOf(error.data).includes(TOO_OLD)) {
      return { kind: "report-too-old" } as const;
    }
    if ([400, 409, 422].includes(error.status)) {
      return { kind: "report-invalid" } as const;
    }
  }
  return problemOf(error, "janitor-problem");
}

/**
 * Records a visit from a scanned label. Only a scan that waited for signal sends
 * the phone's time, so it counts for the shift it was made on; a slow phone clock
 * must not move a scan sent at once.
 */
export async function startVisit(
  session: SessionCaller,
  scan: {
    /** The same key always answers with the same visit. */
    readonly key: string;
    readonly qrToken: string;
    readonly scannedAt?: string;
  }
): Promise<Outcome<CleanerVisit>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialStartVisit({
        body: {
          qrToken: scan.qrToken,
          idempotencyKey: scan.key,
          scannedAt: scan.scannedAt,
        },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = janitorialStartVisitResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return { ok: false, problem: scanProblem(error, "janitor-visit") };
  }
}

/** Marks a visit done. Repeating it returns the same record. */
export async function completeVisit(
  session: SessionCaller,
  visitId: string
): Promise<Outcome<CleanerVisit>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialCompleteVisit({
        path: { visit_id: visitId },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = janitorialCompleteVisitResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    // 404: the visit is not this cleaner's or is gone; trying again never helps.
    if (isHttpError(error) && error.status === 404) {
      return { ok: false, problem: { kind: "visit-gone" } };
    }
    return failed(error, "janitor-visit");
  }
}

/** Reports a problem in an area of the cleaner's own shift (no photo yet). */
export async function reportProblem(
  session: SessionCaller,
  report: {
    readonly areaId: number;
    readonly category: CleanerProblemPropertiesCategoryEnum;
    /** The cleaner's own words; empty when the kind says enough. */
    readonly description: string;
    /** The outbox job's key: a retry of the same report returns the first one. */
    readonly idempotencyKey?: string;
    /** When it was made: one that waited for signal counts for that shift. */
    readonly scannedAt?: string;
  }
): Promise<Outcome<CleanerProblem>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialReportProblem({
        body: report,
        signal: signal(),
      });
      return response.data;
    });
    const parsed = janitorialReportProblemResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return { ok: false, problem: reportFailure(error) };
  }
}

/** The cleaner's own reports, newest as the API returns them. */
export async function loadMyProblems(
  session: SessionCaller
): Promise<Outcome<CleanerProblem[]>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialListMyProblems({ signal: signal() });
      return response.data;
    });
    const parsed = janitorialListMyProblemsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return failed(error, "janitor-my-reports");
  }
}

/** The server's wording when a clock-in is outside the shift window (`NOT_ON_SHIFT_NOW`). */
const SHIFT_NOT_ON_NOW = "not on now";

/**
 * What a refused clock-in means. 403 is the window only when the server says so
 * (else the account cannot use the app); 404 is a shift that changed, which is
 * expected and not reported; 422 is a phone clock a day or more off.
 */
function clockInFailure(error: unknown) {
  if (isHttpError(error)) {
    if (error.status === 403) {
      return detailOf(error.data).includes(SHIFT_NOT_ON_NOW)
        ? ({ kind: "clock-in-closed" } as const)
        : ({ kind: "forbidden" } as const);
    }
    if (error.status === 404) {
      return { kind: "shift-gone" } as const;
    }
    if (error.status === 409) {
      return { kind: "already-clocked-in" } as const;
    }
    if (error.status === 422) {
      return { kind: "clock-wrong" } as const;
    }
  }
  return problemOf(error, "janitor-clock-in");
}

/**
 * Clocks the cleaner in on one of their own shifts. The key makes a retry after a
 * lost answer safe: the server returns the same record with `duplicate` set. The
 * phone's clock goes along as evidence only; the server sets the time.
 */
export async function clockIn(
  session: SessionCaller,
  shiftId: string,
  idempotencyKey: string,
  deviceTime: Date
): Promise<Outcome<CleanerClockIn>> {
  try {
    const data = await session.call(async () => {
      const response = await janitorialClockIn({
        path: { assignment_id: shiftId },
        body: { idempotencyKey, deviceTime: deviceTime.toISOString() },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = janitorialClockInResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return { ok: true, value: parsed.data };
  } catch (error) {
    return { ok: false, problem: clockInFailure(error) };
  }
}
