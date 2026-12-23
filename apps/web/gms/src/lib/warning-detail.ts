import type {
  CapAlertPublicView,
  CapCertainty,
  CapInfoPublic,
} from "@barrelsgd/api-client";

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

const isPast = (iso: string | null | undefined, at: number) =>
  Boolean(iso) && new Date(iso ?? "").getTime() <= at;

/**
 * The info block the public reads, chosen as the warnings feed chooses it
 * (`select_public_warnings`): not over, then already started, then English, then
 * authored order. A page must never give the instructions of a block that is over while
 * another one still counts. A warning that was withdrawn is read as at that moment.
 */
export function primaryInfo(
  alert: CapAlertPublicView,
  now: Date
): CapInfoPublic | null {
  const withdrawn = alert.expired_at
    ? new Date(alert.expired_at).getTime()
    : Number.POSITIVE_INFINITY;
  const at = Math.min(withdrawn, now.getTime());
  const rank = (info: CapInfoPublic) => [
    Number(isPast(info.expires, at)),
    Number(Boolean(info.effective) && !isPast(info.effective, at)),
    Number(!(info.language ?? "en").toLowerCase().startsWith("en")),
    info.sequence,
  ];
  const [first] = [...(alert.info ?? [])].sort((a, b) => {
    const other = rank(b);
    return (
      rank(a)
        .map((value, index) => value - (other[index] ?? 0))
        .find((difference) => difference !== 0) ?? 0
    );
  });
  return first ?? null;
}

/**
 * A warning in the shape of the GMS content contract
 * (docs/operations/warning-ibf-framework.md §6): what is expected, what to do,
 * where, when, and how likely.
 */
export interface WarningDetail {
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
  sender: string;
  severity: NonNullable<CapInfoPublic["severity"]>;
  starts: string | null;
  status: CapAlertPublicView["status"];
  whatToExpect: string;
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
  const info = primaryInfo(alert, now);
  if (!info) {
    return null;
  }
  const ended = endedHow(alert, now);
  return {
    areas: (info.areas ?? []).map((area) => area.area_desc),
    cancels: alert.msg_type === "Cancel" ? cancelledWarnings(alert) : null,
    cancellationReason: ended === "cancelled" ? whyCancelled(alert) : null,
    certainty: CERTAINTY_LABEL[info.certainty ?? "Unknown"],
    ended,
    endedAt: ended ? formatWarningTime(endedAt(alert, now)) : null,
    event: info.event,
    expires: formatWarningTime(info.expires),
    headline: info.headline,
    identifier: alert.identifier,
    instruction: info.instruction?.trim() || null,
    issued: formatWarningTime(alert.sent),
    sender: info.sender_name || "Grenada Meteorological Service",
    severity: info.severity ?? "Unknown",
    starts: formatWarningTime(info.onset ?? info.effective),
    status: alert.status,
    whatToExpect: info.description,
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
      const info = primaryInfo(alert, now);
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
