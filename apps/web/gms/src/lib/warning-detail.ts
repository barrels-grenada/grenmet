import type {
  CapAlertPublicView,
  CapCertainty,
  CapInfoPublic,
} from "@barrelsgd/api-client";
import {
  hasEnded,
  hasStarted,
  otherPartsOnPage,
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

/**
 * The warnings that a Cancel message withdrew, in its order. Their pages say that they
 * were cancelled and why. Empty for every other message.
 */
export function cancelledWarnings(alert: CapAlertPublicView): string[] {
  if (alert.msg_type !== "Cancel") return [];
  return [...(alert.references ?? [])]
    .sort((a, b) => a.sequence - b.sequence)
    .map((reference) => reference.identifier)
    .filter((identifier) => identifier !== alert.identifier);
}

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
  /** Set only for a Cancel message with a text of its own: what it withdrew. */
  cancels: string[] | null;
  certainty: string;
  ended: "cancelled" | "expired" | null;
  /** Grenada-time text for when it ended, if the record says. */
  endedAt: string | null;
  event: string;
  expires: string | null;
  headline: string;
  identifier: string;
  instruction: string | null;
  issued: string | null;
  /** The other parts that are not over: other areas with their own level. */
  others: WarningPartDetail[];
  sender: string;
  severity: NonNullable<CapInfoPublic["severity"]>;
  starts: string | null;
  /** The part shown is still to start. */
  startsLater: boolean;
  status: CapAlertPublicView["status"];
  whatToExpect: string;
}

/** What one part of a warning says. */
export interface WarningPartDetail
  extends Pick<
    WarningDetail,
    | "areas"
    | "expires"
    | "headline"
    | "instruction"
    | "severity"
    | "starts"
    | "whatToExpect"
  > {
  id: string;
}

function toPartDetail(info: CapInfoPublic): WarningPartDetail {
  return {
    areas: (info.areas ?? []).map((area) => area.area_desc),
    expires: formatWarningTime(info.expires),
    headline: info.headline,
    id: info.id,
    instruction: info.instruction?.trim() || null,
    severity: info.severity ?? "Unknown",
    starts: formatWarningTime(info.onset ?? info.effective),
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
    cancels: alert.msg_type === "Cancel" ? cancelledWarnings(alert) : null,
    cancellationReason: ended === "cancelled" ? whyCancelled(alert) : null,
    certainty: CERTAINTY_LABEL[info.certainty ?? "Unknown"],
    ended,
    endedAt: ended ? formatWarningTime(endedAt(alert, now)) : null,
    event: info.event,
    identifier: alert.identifier,
    issued: formatWarningTime(alert.sent),
    others: otherPartsOnPage(alert, now).map(toPartDetail),
    sender: info.sender_name || "Grenada Meteorological Service",
    startsLater: !hasStarted(info, now),
    status: alert.status,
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
