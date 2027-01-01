import type { CapAlertPublicView } from "@barrelsgd/api-client";
import type { WarningLevel } from "@barrelsgd/gms/warning-levels";
import {
  WARNING_LEVEL_LABEL,
  WARNING_SEVERITY_RANK,
} from "@barrelsgd/gms/warning-levels";
import {
  hasEnded,
  hasStarted,
  otherParts,
  otherPartsOnPage,
  partInEffect,
  partLevel,
  partOnPage,
  partToTell,
} from "@barrelsgd/gms/warning-parts";

// Pure mapping helpers for the public alert hub. Safe in Server and Client
// Components; fetching and the last-known-good store live in cap-api.ts.

export type Severity = "Extreme" | "Severe" | "Moderate" | "Minor" | "Unknown";
export type Urgency = "Immediate" | "Expected" | "Future" | "Past" | "Unknown";

const URGENCY_RANK: Record<Urgency, number> = {
  Immediate: 0,
  Expected: 1,
  Future: 2,
  Past: 3,
  Unknown: 4,
};

// The level mapping is shared with the GMS site so the public sees exactly
// the colour the forecaster issued: Minor Green, Moderate Yellow "Be aware",
// Severe Orange "Be prepared", Extreme Red "Take action now".
export {
  severityLevel,
  WARNING_LEVEL_COLOUR_NAME,
  WARNING_LEVEL_LABEL,
  WARNING_LEVEL_MAP_FILL,
  WARNING_LEVEL_SURFACE,
  type WarningLevel,
  warningLevelHeading,
} from "@barrelsgd/gms/warning-levels";

type Info = NonNullable<CapAlertPublicView["info"]>[number];

/** What one part of an alert says: its level, areas, times and text. */
export interface PartView {
  areas: string[];
  description: string;
  effective: string | null;
  expectedFrom: string | null;
  expires: string | null;
  headline: string;
  id: string;
  instruction: string | null;
  level: WarningLevel;
}

/** What one alert looks like on a card, flattened from CAP's nested shape. */
export interface AlertView {
  areas: string[];
  certainty: string;
  description: string;
  effective: string | null;
  /** When it ended, if the record says (cancel or expiry time); else null. */
  endedAt: string | null;
  event: string;
  expectedFrom: string | null;
  expires: string | null;
  headline: string;
  identifier: string;
  instruction: string | null;
  level: WarningLevel;
  lifecycle: string;
  msgType: string;
  /** The other parts that are not over: other areas with their own level. */
  others: PartView[];
  /** Identifier of the warning that replaced this one, if any. */
  replacedBy: string | null;
  sent: string;
  severity: Severity;
  /** The part shown is still to start. */
  startsLater: boolean;
  status: string;
  urgency: Urgency;
}

/** When a cancelled or expired alert ended; null while the record gives none. */
function endedAtOf(
  alert: CapAlertPublicView,
  expires: string | null
): string | null {
  if (alert.lifecycle_state === "CANCELLED" || alert.msg_type === "Cancel") {
    return alert.expired_at ?? alert.updated_at ?? null;
  }
  if (alert.lifecycle_state === "EXPIRED") {
    return alert.expired_at ?? expires;
  }
  if (alert.replaced_by_identifier) {
    // The page swaps in the replacement's sent time when it can read it.
    return alert.updated_at ?? null;
  }
  return null;
}

const minuteOf = (time: string) => Math.floor(Date.parse(time) / 60_000);

function toPartView(
  info: Info,
  alert: CapAlertPublicView,
  withdrawn: boolean
): PartView {
  const areas = (info.areas ?? []).map((area) => area.area_desc.trim());
  const level = partLevel(info);
  const start = info.effective ?? alert.sent;
  const separateOnset =
    info.onset &&
    alert.msg_type !== "Cancel" &&
    level !== "all-clear" &&
    minuteOf(info.onset) > minuteOf(start)
      ? info.onset
      : null;
  const expectedFrom =
    !withdrawn &&
    separateOnset &&
    minuteOf(separateOnset) > minuteOf(alert.sent)
      ? separateOnset
      : null;
  return {
    areas: [...new Set(areas)].filter(Boolean),
    description: info.description,
    effective: separateOnset ? start : (info.effective ?? info.onset ?? null),
    expectedFrom,
    expires: info.expires ?? null,
    headline: info.headline,
    id: info.id,
    instruction: info.instruction ?? null,
    level,
  };
}

/**
 * Flattens a CAP alert to what its own page shows at `now` (`partOnPage`). Returns
 * null for an alert with no info block, which has nothing to display.
 */
export function toAlertView(
  alert: CapAlertPublicView,
  now = new Date()
): AlertView | null {
  const info = partOnPage(alert, now);
  return info ? viewOf(alert, info, otherPartsOnPage(alert, now), now) : null;
}

function viewOf(
  alert: CapAlertPublicView,
  info: Info,
  others: Info[],
  now: Date
): AlertView {
  const endedAt = alert.expired_at;
  const endedEarly =
    alert.lifecycle_state === "EXPIRED" &&
    endedAt &&
    alert.info?.some(
      (block) =>
        !block.expires || Date.parse(block.expires) > Date.parse(endedAt)
    );
  const withdrawn =
    alert.lifecycle_state === "CANCELLED" ||
    Boolean(alert.replaced_by_identifier || endedEarly);
  const { id: _id, ...part } = toPartView(info, alert, withdrawn);
  return {
    ...part,
    certainty: info.certainty ?? "Unknown",
    event: info.event,
    identifier: alert.identifier,
    endedAt: endedAtOf(alert, part.expires),
    lifecycle: alert.lifecycle_state,
    msgType: alert.msg_type,
    replacedBy: alert.replaced_by_identifier ?? null,
    others: others.map((other) => toPartView(other, alert, withdrawn)),
    sent: alert.sent,
    severity: info.severity ?? "Unknown",
    startsLater: !hasStarted(info, now),
    status: alert.status,
    urgency: info.urgency ?? "Unknown",
  };
}

/** An All Clear last; then most severe, most urgent and most recently sent first. */
export function compareAlerts(a: AlertView, b: AlertView): number {
  return (
    Number(a.level === "all-clear") - Number(b.level === "all-clear") ||
    WARNING_SEVERITY_RANK[a.severity] - WARNING_SEVERITY_RANK[b.severity] ||
    URGENCY_RANK[a.urgency] - URGENCY_RANK[b.urgency] ||
    Date.parse(b.sent) - Date.parse(a.sent)
  );
}

export function sortBySeverity(views: AlertView[]): AlertView[] {
  return [...views].sort(compareAlerts);
}

/** Newest first, for the history list. */
export function sortNewestFirst(views: AlertView[]): AlertView[] {
  return [...views].sort((a, b) => Date.parse(b.sent) - Date.parse(a.sent));
}

/**
 * True while the alert has not ended: it may still have to start. Cancel messages are
 * never active warnings, and an alert past its expiry is dropped even if the API still
 * lists it: last-known-good data must not resurrect an ended warning.
 */
export function isInForce(view: AlertView, now: Date): boolean {
  if (view.msgType === "Cancel" || view.replacedBy) {
    return false;
  }
  if (view.lifecycle === "EXPIRED" || view.lifecycle === "CANCELLED") {
    return false;
  }
  if (view.expires && Date.parse(view.expires) <= now.getTime()) {
    return false;
  }
  return true;
}

/**
 * True while what the alert says to do counts. A Cancel message warns of nothing, but
 * its own advice ("boats can return") counts until its text is over.
 */
export function isAdviceForNow(view: AlertView, now: Date): boolean {
  return view.msgType === "Cancel"
    ? view.lifecycle !== "EXPIRED" &&
        !(view.expires && Date.parse(view.expires) <= now.getTime())
    : isInForce(view, now);
}

/** The time to show beside "Ended": the recorded end, else the expiry. */
export function endedTime(view: AlertView): string | null {
  return view.endedAt ?? view.expires;
}

export interface ActiveSplit {
  /** Real warnings (status Actual) in effect, most severe first. */
  actual: AlertView[];
  /**
   * Real warnings with a part that still has to start, the next one first. A warning
   * that is in effect stands here too when another part of it starts later.
   */
  later: AlertView[];
}

/**
 * Of the parts still to come the first to start, the most severe only between equal
 * starts, as `select_public_warnings` picks it. An All Clear only when none warns.
 */
function nextPart(info: readonly Info[], now: Date): Info | null {
  const toCome = info.filter(
    (part) => !(hasStarted(part, now) || hasEnded(part, now))
  );
  const warns = toCome.filter((part) => partLevel(part) !== "all-clear");
  const parts = warns.length > 0 ? warns : toCome;
  const start = (part: Info) => Date.parse(part.effective ?? "");
  const first = Math.min(...parts.map(start));
  return partToTell(
    parts.filter((part) => start(part) === first),
    now
  );
}

/**
 * The public API serves only Actual alerts on its alert feeds (#4299), so the
 * hub never shows drills; any other status that slips through is dropped here
 * rather than presented as a live warning. The feed also holds warnings that start
 * later. Those do not count as active and give no level, but a page names them with
 * their start, so it never says that there is nothing while a warning is out.
 */
export function splitActive(
  alerts: CapAlertPublicView[],
  now: Date
): ActiveSplit {
  const actual: AlertView[] = [];
  const later: AlertView[] = [];
  const add = (list: AlertView[], alert: CapAlertPublicView, info: Info) => {
    const view = viewOf(alert, info, otherParts(alert.info, info, now), now);
    if (isInForce(view, now)) {
      list.push(view);
    }
  };
  for (const alert of alerts.filter(({ status }) => status === "Actual")) {
    const current = partInEffect(alert.info, now);
    const coming = nextPart(alert.info ?? [], now);
    if (current) {
      add(actual, alert, current);
    }
    // That an area is safe again later is no news beside a warning in effect.
    if (coming && !(current && partLevel(coming) === "all-clear")) {
      add(later, alert, coming);
    }
  }
  const start = (view: AlertView) => Date.parse(view.effective ?? view.sent);
  return {
    actual: sortBySeverity(actual),
    later: sortBySeverity(later).sort((a, b) => start(a) - start(b)),
  };
}

/** The level for the whole feed: the worst alert in effect wins. */
export function overallLevel(actual: AlertView[]): WarningLevel {
  const first = sortBySeverity(actual)[0];
  return first ? first.level : "none";
}

/** The alerts that count: an All Clear warns of nothing. */
const countActive = ({ actual }: ActiveSplit) =>
  actual.filter((view) => view.level !== "all-clear").length;

/** The alerts to come that warn. An All Clear to come is listed, but is no alert. */
const countLater = ({ later }: ActiveSplit) =>
  later.filter((view) => view.level !== "all-clear").length;

/** The colour of the home banner: grey, not green, while alerts only start later. */
export function bannerLevel(split: ActiveSplit): WarningLevel {
  return countActive(split) === 0 && countLater(split) > 0
    ? "unknown"
    : overallLevel(split.actual);
}

/**
 * Status line of the home banner. "No active alerts" and "All clear" only when no
 * warning is to come.
 */
export function statusLine(split: ActiveSplit): string {
  const label = WARNING_LEVEL_LABEL[overallLevel(split.actual)];
  const active = countActive(split);
  const later = countLater(split);
  if (active > 0) {
    return `${label} · ${active} active`;
  }
  if (later > 0) {
    return later === 1 ? "1 alert starts later" : `${later} alerts start later`;
  }
  return label;
}

// ---------------------------------------------------------------- freshness

/**
 * Feed data older than this is called stale. The API caches for 30 s and this
 * app revalidates every 60 s, so five minutes means several refreshes failed.
 */
export const STALE_AFTER_MINUTES = 5;

export interface Freshness {
  ageMinutes: number;
  stale: boolean;
}

export function freshness(
  fetchedAt: Date,
  now: Date,
  staleAfterMinutes = STALE_AFTER_MINUTES
): Freshness {
  const ageMinutes = Math.max(
    0,
    Math.floor((now.getTime() - fetchedAt.getTime()) / 60_000)
  );
  return { ageMinutes, stale: ageMinutes >= staleAfterMinutes };
}

/** Grenada is UTC-4 all year, with no daylight saving. */
export const GRENADA_TIME_ZONE = "America/Grenada";

/** "14:32" in Grenada time. */
export function formatClock(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    timeZone: GRENADA_TIME_ZONE,
  }).format(date);
}

/** "18 Oct 2026, 10:05" in Grenada time: the date and time a feed was read. */
export function formatUpdated(date: Date): string {
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    hour: "2-digit",
    hour12: false,
    minute: "2-digit",
    month: "short",
    timeZone: GRENADA_TIME_ZONE,
    year: "numeric",
  }).format(date);
}

/** "Mon 19 Oct, 14:32" in Grenada time; "Not set" when absent. */
export function formatWhen(iso: string | null): string {
  if (!iso) {
    return "Not set";
  }
  const date = new Date(iso);
  if (Number.isNaN(date.getTime())) {
    return "Not set";
  }
  const day = new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: GRENADA_TIME_ZONE,
    weekday: "short",
  }).format(date);
  return `${day}, ${formatClock(date)}`;
}

// ------------------------------------------------------------------- paging

export interface Page<T> {
  items: T[];
  page: number;
  pageCount: number;
  total: number;
}

/** Clamps a requested page (from a query string) into range. */
export function paginate<T>(
  items: T[],
  requested: unknown,
  size = 20
): Page<T> {
  const total = items.length;
  const pageCount = Math.max(1, Math.ceil(total / size));
  const parsed = Number.parseInt(String(requested ?? "1"), 10);
  const page = Number.isFinite(parsed)
    ? Math.min(Math.max(parsed, 1), pageCount)
    : 1;
  return {
    items: items.slice((page - 1) * size, page * size),
    page,
    pageCount,
    total,
  };
}
