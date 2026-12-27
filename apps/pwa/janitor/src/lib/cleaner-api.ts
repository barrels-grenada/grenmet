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

/** Grenada's calendar date as YYYY-MM-DD, with the days around it. */
export function grenadaDates(now: Date): {
  today: string;
  tomorrow: string;
  yesterday: string;
} {
  const local = now.getTime() - GRENADA_OFFSET_MS;
  return {
    today: isoDate(local),
    tomorrow: isoDate(local + DAY_MINUTES * MINUTE_MS),
    yesterday: isoDate(local - DAY_MINUTES * MINUTE_MS),
  };
}

function clockMinutes(hhmm: string): number {
  const [hours, minutes] = hhmm.split(":").map(Number);
  return (hours ?? 0) * 60 + (minutes ?? 0);
}

/** When a shift starts and ends (epoch ms); an end at or before the start is the next day. */
export function shiftHours(shift: CleanerShift): {
  readonly end: number;
  readonly start: number;
} {
  const day = Date.parse(`${shift.workDate}T00:00:00Z`) + GRENADA_OFFSET_MS;
  const starts = clockMinutes(shift.startsAt);
  const ends = clockMinutes(shift.endsAt);
  return {
    end: day + (ends <= starts ? ends + DAY_MINUTES : ends) * MINUTE_MS,
    start: day + starts * MINUTE_MS,
  };
}

/** When the API starts and stops counting the shift as on, in epoch ms. */
export function shiftWindow(shift: CleanerShift) {
  const { end, start } = shiftHours(shift);
  return {
    opensAt: start - GRACE_BEFORE_MINUTES * MINUTE_MS,
    closesAt: end + GRACE_AFTER_MINUTES * MINUTE_MS,
  };
}

/** Whether the API counts this shift as on at a time (the same window as a visit). */
export function shiftIsOn(shift: CleanerShift, at: Date): boolean {
  const { closesAt, opensAt } = shiftWindow(shift);
  const time = at.getTime();
  return opensAt <= time && time <= closesAt;
}

/** The shifts of yesterday, today and tomorrow with their areas, and the visits since yesterday. */
export async function loadToday(
  session: SessionCaller,
  now: Date
): Promise<Outcome<TodayData>> {
  const { tomorrow, yesterday } = grenadaDates(now);
  try {
    const [shifts, visits] = await Promise.all([
      session.call(async () => {
        const response = await janitorialListMyShifts({
          query: { from: yesterday, to: tomorrow },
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
      value: { shifts: parsedShifts.data, visits: parsedVisits.data },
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
