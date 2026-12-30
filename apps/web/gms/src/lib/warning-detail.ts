import type {
  CapAlertPublicView,
  CapCertainty,
  CapInfoPublic,
} from "@barrelsgd/api-client";
import type { WarningLevel } from "@barrelsgd/gms/warning-levels";
import {
  cancelledWarning,
  hasEnded,
  hasStarted,
  otherPartsOnPage,
  partLevel,
  partOnPage,
} from "@barrelsgd/gms/warning-parts";

const GRENADA_TIME = new Intl.DateTimeFormat("en-GB", {
  day: "numeric",
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  month: "short",
  timeZone: "America/Grenada",
  weekday: "short",
});

/** "Thu 24 Sept, 6:00 pm AST" — warnings always state local time and zone. */
export function formatWarningTime(
  iso: string | null | undefined
): string | null {
  if (!iso) {
    return null;
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return null;
  }
  return `${GRENADA_TIME.format(date)} AST`;
}

/** CAP certainty in the plain words of the GMS likelihood scale. */
export const CERTAINTY_LABEL: Record<CapCertainty, string> = {
  Observed: "Happening now",
  Likely: "Likely",
  Possible: "Possible",
  Unlikely: "Unlikely",
  Unknown: "Not stated",
};

/** Path of a warning's own page. CAP identifiers may contain `:` and `.`. */
export function warningHref(identifier: string): string {
  return `/alerts/${encodeURIComponent(identifier)}`;
}

/**
 * Whether a warning has a page of its own. The public API serves only Actual
 * alerts by identifier (#4299), so Exercise, Test and System messages shown
 * on the warnings list as labelled drills have no page to link to.
 */
export function hasWarningPage(status: string): boolean {
  return status === "Actual";
}

/**
 * A warning in the shape of the GMS content contract
 * (docs/operations/warning-ibf-framework.md §6): what is expected, what to do,
 * where, when, and how likely.
 */
export interface WarningDetail {
  /** What it says to do counts now: until it ends, or until a Cancel's text is over. */
  adviceForNow: boolean;
  areas: string[];
  cancellationReason: string | null;
  /** Only for a Cancel message: the warning that it ended. */
  cancelled: string | null;
  /** This is a Cancel message with a text of its own. */
  cancels: boolean;
  certainty: string;
  ended: "cancelled" | "expired" | null;
  /** Grenada-time text for when it ended, if the record says. */
  endedAt: string | null;
  event: string;
  /** When the hazard itself is expected, only when that is another time than the start. */
  expectedFrom: string | null;
  expires: string | null;
  headline: string;
  identifier: string;
  instruction: string | null;
  issued: string | null;
  level: WarningLevel;
  /** The other parts that are not over: other areas with their own level. */
  others: WarningPartDetail[];
  sender: string;
  severity: NonNullable<CapInfoPublic["severity"]>;
  /** From when it counts, everywhere on the page. */
  starts: string | null;
  /** The same time, null once it has started. */
  startsLater: string | null;
  status: CapAlertPublicView["status"];
  whatToExpect: string;
}

/** What one part of a warning says. */
export interface WarningPartDetail
  extends Pick<
    WarningDetail,
    | "areas"
    | "expectedFrom"
    | "expires"
    | "headline"
    | "instruction"
    | "level"
    | "severity"
    | "starts"
    | "whatToExpect"
  > {
  id: string;
}

function toPartDetail(info: CapInfoPublic): WarningPartDetail {
  const starts = formatWarningTime(info.effective);
  const expected = formatWarningTime(info.onset);
  return {
    areas: (info.areas ?? []).map((area) => area.area_desc),
    expectedFrom: expected === starts ? null : expected,
    expires: formatWarningTime(info.expires),
    headline: info.headline,
    id: info.id,
    instruction: info.instruction?.trim() || null,
    level: partLevel(info),
    severity: info.severity ?? "Unknown",
    starts,
    whatToExpect: info.description,
  };
}

function naturalEndAt(alert: CapAlertPublicView, now: Date): string | null {
  if (alert.lifecycle_state !== "PUBLISHED" || alert.replaced_by_identifier) {
    return null;
  }
  const expires = alert.info?.map((info) => info.expires);
  if (!expires?.length || expires.some((value) => !value)) {
    return null;
  }
  const times = expires.map((value) => new Date(value ?? "").getTime());
  if (times.some((time) => Number.isNaN(time) || time > now.getTime())) {
    return null;
  }
  return new Date(Math.max(...times)).toISOString();
}

function endedHow(
  alert: CapAlertPublicView,
  now: Date
): WarningDetail["ended"] {
  // A Cancel message is never in force, whatever level its own text has.
  if (alert.msg_type === "Cancel") {
    return "cancelled";
  }
  if (alert.replaced_by_identifier) {
    return null;
  }
  if (alert.lifecycle_state === "CANCELLED") {
    return "cancelled";
  }
  if (alert.lifecycle_state === "EXPIRED") {
    return "expired";
  }
  return naturalEndAt(alert, now) ? "expired" : null;
}

function endedAt(alert: CapAlertPublicView, now: Date): string | null {
  // A Cancel message ends its warning when it is sent; its own end says nothing.
  if (alert.msg_type === "Cancel") {
    return alert.sent;
  }
  return (
    alert.expired_at ??
    naturalEndAt(alert, now) ??
    (alert.lifecycle_state === "PUBLISHED" ? null : alert.updated_at)
  );
}

function whyCancelled(alert: CapAlertPublicView): string | null {
  const reason =
    alert.msg_type === "Cancel" ? alert.note : alert.cancellation_reason;
  return reason?.trim() || null;
}

export function toWarningDetail(
  alert: CapAlertPublicView,
  now = new Date()
): WarningDetail | null {
  const info = partOnPage(alert, now);
  if (!info) {
    return null;
  }
  const ended = endedHow(alert, now);
  const { id: _id, ...part } = toPartDetail(info);
  return {
    ...part,
    adviceForNow:
      alert.msg_type === "Cancel"
        ? alert.lifecycle_state !== "EXPIRED" && !hasEnded(info, now)
        : ended === null,
    cancelled: cancelledWarning(alert),
    cancels: alert.msg_type === "Cancel",
    cancellationReason: ended === "cancelled" ? whyCancelled(alert) : null,
    certainty: CERTAINTY_LABEL[info.certainty ?? "Unknown"],
    ended,
    endedAt: ended ? formatWarningTime(endedAt(alert, now)) : null,
    event: info.event,
    identifier: alert.identifier,
    issued: formatWarningTime(alert.sent),
    others: otherPartsOnPage(alert, now).map(toPartDetail),
    sender: info.sender_name || "Grenada Meteorological Service",
    startsLater: hasStarted(info, now)
      ? null
      : formatWarningTime(info.effective),
    status: alert.status,
  };
}

/**
 * How much of a warning is prepared for later, at most: its starts and ends to come, times
 * its parts, because each of them carries every part again. 250 parts made 241 MB. Grenada
 * has seven warning areas. In two languages, each part with its own start and end, that is
 * 14 parts and 28 times, or 392: 0.4 MB with texts of 500 characters, 2.4 MB with the
 * longest that the API takes.
 */
export const MOST_PREPARED = 400;

/**
 * What the page of a warning says from each start and end of a part. An open page that
 * gets no answer goes on with these (`AsPartsChange`), so it shows no part that is over
 * and doesn't miss a worse one that begins. For a very large warning nothing is prepared:
 * `unknownFrom` is then its next start or end, from which such a page can't tell what holds.
 * `now` is the time that the page's own text was made for.
 */
export function detailsAtEachChange(
  alert: CapAlertPublicView,
  now: Date
): { later: { detail: WarningDetail; from: number }[]; unknownFrom?: number } {
  if (alert.lifecycle_state !== "PUBLISHED") return { later: [] };
  const parts = alert.info ?? [];
  const times = parts
    .flatMap(({ effective, expires }) => [effective, expires])
    .map((time) => Date.parse(time ?? ""))
    .filter((time) => time > now.getTime())
    .sort((a, b) => a - b);
  const changes = [...new Set(times)];
  if (changes.length * parts.length > MOST_PREPARED) {
    return { later: [], unknownFrom: changes[0] };
  }
  return {
    later: changes.flatMap((from) => {
      const detail = toWarningDetail(alert, new Date(from));
      return detail ? { detail, from } : [];
    }),
  };
}

export interface EndedWarning {
  endedAt: string;
  event: string;
  headline: string;
  how: "cancelled" | "expired";
  identifier: string;
}

export const RECENTLY_ENDED_WINDOW_MS = 24 * 60 * 60 * 1000;

/**
 * Warnings that ended in the last 24 hours, newest first. GMS issues the
 * all-clear explicitly (framework §3), so an ended warning stays visible in
 * grey for a day rather than silently disappearing.
 */
export function recentlyEnded(
  alerts: CapAlertPublicView[],
  now: Date,
  windowMs: number = RECENTLY_ENDED_WINDOW_MS
): EndedWarning[] {
  const cutoff = now.getTime() - windowMs;
  return alerts
    .flatMap((alert) => {
      // The warning that a Cancel message withdrew is in this list itself.
      if (alert.replaced_by_identifier || alert.msg_type === "Cancel") {
        return [];
      }
      const info = partOnPage(alert, now);
      const end =
        alert.expired_at ??
        naturalEndAt(alert, now) ??
        (alert.lifecycle_state === "CANCELLED" ||
        alert.lifecycle_state === "EXPIRED"
          ? alert.updated_at
          : null);
      if (!end) {
        return [];
      }
      const time = new Date(end).getTime();
      if (
        !info ||
        alert.status !== "Actual" ||
        Number.isNaN(time) ||
        time < cutoff ||
        time > now.getTime()
      ) {
        return [];
      }
      return [
        {
          endedAt: formatWarningTime(end) ?? end,
          event: info.event,
          headline: info.headline,
          how:
            alert.lifecycle_state === "CANCELLED"
              ? ("cancelled" as const)
              : ("expired" as const),
          identifier: alert.identifier,
          sortKey: time,
        },
      ];
    })
    .sort((a, b) => b.sortKey - a.sortKey)
    .map(({ sortKey: _sortKey, ...ended }) => ended);
}
