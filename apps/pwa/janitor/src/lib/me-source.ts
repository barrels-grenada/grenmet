// What the shared Me tab (packages/pwa-kit, #2890) needs from this app: the
// loaders for its sections and the call that sends a clock-in punch. Every
// answer must match the generated schema before a screen shows it.
//
// Janitor serves contractor cleaners: a janitorial `staff` row, no HR
// employment, so no payslips and no leave. (Telling an employee apart needs
// `/hr/me/employment`, which wants an organisation id this app does not read
// yet, #2892.) The roster is the cleaner's own shifts.

import type { CapStatus } from "@barrelsgd/api-client";
import {
  capGetPublicWarnings,
  capGetPublicWarningsResponseSchema,
  hrClock,
  hrClockResponseSchema,
  janitorialListMyShifts,
  janitorialListMyShiftsResponseSchema,
  notificationsGetNotifications,
  notificationsGetNotificationsResponseSchema,
} from "@barrelsgd/api-client";
import type {
  MeNotice,
  MeShift,
  MeSource,
  MeWarning,
} from "@barrelsgd/pwa-kit/components/me-tab";
import type {
  QueuedPunch,
  SendResult,
} from "@barrelsgd/pwa-kit/lib/punch-outbox";
import { invalidResponse, isHttpError } from "@/lib/problems";
import type { JanitorSession } from "@/lib/session";

const REQUEST_TIMEOUT_MS = 15_000;
const DAY_MS = 24 * 60 * 60 * 1000;
const ROSTER_DAYS = 7;
const NOTICE_COUNT = 20;
/** Grenada is UTC-4 all year; the API reads shift dates in its time. */
const GRENADA_OFFSET_MS = 4 * 60 * 60 * 1000;

function signal(): AbortSignal {
  return AbortSignal.timeout(REQUEST_TIMEOUT_MS);
}

function grenadaDate(epochMs: number): string {
  return new Date(epochMs - GRENADA_OFFSET_MS).toISOString().slice(0, 10);
}

/** A shift's times for display; an end at or before the start runs past midnight. */
export function shiftTimes(
  workDate: string,
  startsAt: string,
  endsAt: string
): { starts: string; ends: string } {
  return {
    starts: `${workDate} ${startsAt}`,
    ends: endsAt <= startsAt ? `${endsAt} (next day)` : endsAt,
  };
}

/** The cleaner's own shifts for the next week, from `/janitorial/me/shift-assignments`. */
export function rosterLoader(
  session: JanitorSession,
  now: () => Date = () => new Date()
): () => Promise<MeShift[]> {
  return async () => {
    const start = now().getTime();
    const data = await session.call(async () => {
      const response = await janitorialListMyShifts({
        query: {
          from: grenadaDate(start),
          to: grenadaDate(start + ROSTER_DAYS * DAY_MS),
        },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = janitorialListMyShiftsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return parsed.data.map((shift) => ({
      id: shift.id,
      place: shift.zoneName,
      ...shiftTimes(shift.workDate, shift.startsAt, shift.endsAt),
    }));
  };
}

/** The person's own notices, from `GET /notifications`. */
export function noticesLoader(
  session: JanitorSession
): () => Promise<MeNotice[]> {
  return async () => {
    const data = await session.call(async () => {
      const response = await notificationsGetNotifications({
        query: { size: NOTICE_COUNT },
        signal: signal(),
      });
      return response.data;
    });
    const parsed = notificationsGetNotificationsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return parsed.data.data.map((notice) => ({
      id: notice.id,
      title: notice.title,
      body: notice.body,
    }));
  };
}

/** Every active CAP warning, as on the public site (`/api/cap/warnings`). */
export function warningsLoader(
  session: JanitorSession
): () => Promise<MeWarning[]> {
  return async () => {
    const data = await session.call(async () => {
      const response = await capGetPublicWarnings({ signal: signal() });
      return response.data;
    });
    const parsed = capGetPublicWarningsResponseSchema.safeParse(data);
    if (!parsed.success) {
      throw invalidResponse();
    }
    return parsed.data.groups.flatMap((group) =>
      group.alerts.flatMap((alert) => {
        const label = statusLabel(alert.status);
        if (label === null) {
          return [];
        }
        const detail =
          alert.areas.length > 0
            ? `${alert.headline} (${alert.areas.join(", ")})`
            : alert.headline;
        return [
          {
            id: alert.identifier,
            title: label === "" ? alert.event : `${label}: ${alert.event}`,
            detail,
          },
        ];
      })
    );
  };
}

/**
 * How a CAP message's status reads on the phone. A real warning has no label;
 * a drill is labelled so nobody mistakes it for one; messages that are not for
 * the public (System, Draft) are hidden.
 */
export function statusLabel(status: CapStatus): string | null {
  switch (status) {
    case "Actual":
      return "";
    case "Exercise":
      return "Exercise";
    case "Test":
      return "Test";
    default:
      return null;
  }
}

class OwnerChangedError extends Error {
  constructor() {
    super("The person who made this punch is no longer signed in.");
    this.name = "OwnerChangedError";
  }
}

/**
 * Sends one queued punch to the idempotent phone clock-in (`POST /hr/clock`).
 * A punch from another person is held back. A refusal that will not change
 * (the server's 400, 403, 404, 409 or 422) is final; anything else is retried.
 */
export function punchSender(
  session: JanitorSession
): (punch: QueuedPunch) => Promise<SendResult> {
  return async (punch) => {
    if (session.person()?.id !== punch.ownerId) {
      return { outcome: "retry" };
    }
    try {
      const data = await session.call(async () => {
        // Checked again here: the call may have waited for a token renewal,
        // and a different person could have signed in meanwhile.
        if (session.person()?.id !== punch.ownerId) {
          throw new OwnerChangedError();
        }
        const response = await hrClock({
          body: {
            token: punch.token,
            idempotency_key: punch.key,
            device_time: punch.deviceTime,
            location_accuracy_m: punch.accuracyMeters,
          },
          signal: signal(),
        });
        return response.data;
      });
      const parsed = hrClockResponseSchema.safeParse(data);
      // The server answered 200, so it has the punch; a changed shape must not
      // make the phone send it again. Only the duplicate flag is read from it.
      return {
        outcome: parsed.success && parsed.data.duplicate ? "duplicate" : "sent",
      };
    } catch (error) {
      if (
        isHttpError(error) &&
        [400, 403, 404, 409, 422].includes(error.status)
      ) {
        return { outcome: "rejected", code: `http-${error.status}` };
      }
      return { outcome: "retry" };
    }
  };
}

/** The sections this app gives the shared tab. */
export function meSource(session: JanitorSession): MeSource {
  return {
    workerKind: "contractor",
    loadRoster: rosterLoader(session),
    loadNotices: noticesLoader(session),
    loadWarnings: warningsLoader(session),
  };
}
