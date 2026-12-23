import type {
  PublicWarning,
  PublicWarningLater,
  PublicWarnings,
} from "@barrelsgd/api-client";
import { WARNING_SEVERITY_RANK } from "@barrelsgd/gms/warning-levels";

/** The weather site, where each public warning has its page. */
export const PUBLIC_SITE = "https://weather.barrels.gd";

/** A list that the API made longer ago than this is old, however recently it arrived. */
const OLD_MS = 300_000;
const FUTURE_SKEW_MS = 60_000;

export interface PublicWarningsList {
  asOf: string;
  /** The most severe first. */
  inEffect: PublicWarning[];
  /** The next to start first. */
  later: PublicWarningLater[];
  /** Exercise and test messages that the public site shows as practice. */
  practice: number;
  status: "ok";
}

/** One read of the public warnings. A failed read is never an empty list. */
export type PublicWarningsRead = PublicWarningsList | { status: "unavailable" };

const bySeverity = (a: PublicWarning, b: PublicWarning) =>
  WARNING_SEVERITY_RANK[a.severity] - WARNING_SEVERITY_RANK[b.severity];

const isReal = ({ status }: PublicWarning) => status === "Actual";

/**
 * The public feed as the Now view shows it. The API decides what is in effect, what
 * starts later and what is gone; here only practice is set apart, so that it never
 * reaches a screen as a warning.
 */
export function readFeed(
  feed: PublicWarnings,
  now: number
): PublicWarningsRead {
  const age = now - Date.parse(feed.as_of);
  if (!(age <= OLD_MS && age >= -FUTURE_SKEW_MS)) {
    return { status: "unavailable" };
  }
  const started = feed.groups.flatMap((group) => group.alerts);
  const later = feed.later ?? [];
  const practice = [...started, ...later].filter((one) => !isReal(one));
  return {
    asOf: feed.as_of,
    inEffect: started.filter(isReal).sort(bySeverity),
    later: later.filter(isReal),
    practice: new Set(practice.map((one) => one.identifier)).size,
    status: "ok",
  };
}

/**
 * The warnings for a screen that has room for `limit` of them: the most severe, whether
 * they are in effect or start later, so that a red one for tomorrow is never cut behind
 * yellow ones of today. Of two that are equal, the one in effect stays.
 */
export function mostSevere(
  { inEffect, later }: Pick<PublicWarningsList, "inEffect" | "later">,
  limit: number
): Pick<PublicWarningsList, "inEffect" | "later"> & { more: number } {
  const all = [...inEffect, ...later].sort(bySeverity);
  const shown = new Set<PublicWarning>(all.slice(0, limit));
  return {
    inEffect: inEffect.filter((one) => shown.has(one)),
    later: later.filter((one) => shown.has(one)),
    more: all.length - shown.size,
  };
}

/** What a screen knows: the last list that could be read, and whether it is the present one. */
export interface PublicWarningsKnown {
  current: boolean;
  last: PublicWarningsList | null;
}

/** An answer without the list (an older server) counts as a failed read. */
export function learn(
  known: PublicWarningsKnown | null,
  read: PublicWarningsRead | undefined
): PublicWarningsKnown {
  return read?.status === "ok"
    ? { current: true, last: read }
    : { current: false, last: known?.last ?? null };
}
