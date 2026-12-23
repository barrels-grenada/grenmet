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

/** A part that has begun, as it is told among those in effect: without a start. */
const asRunning = ({
  group,
  starts,
  ...warning
}: PublicWarningLater): PublicWarning => warning;

/**
 * The public feed as the Now view shows it. The API decides what is in effect, what
 * starts later and what is gone. The list can be a little older than this moment: a
 * start that has come since counts by the warning's own times, and after an end of one
 * in effect the list is not known until the API has made a new one. Practice is set
 * apart, so that it never reaches a screen as a warning.
 */
export function readFeed(
  feed: PublicWarnings,
  now: number
): PublicWarningsRead {
  const age = now - Date.parse(feed.as_of);
  if (!(age <= OLD_MS && age >= -FUTURE_SKEW_MS)) {
    return { status: "unavailable" };
  }
  const over = ({ expires }: PublicWarning) =>
    expires !== null && Date.parse(expires) <= now;
  const hasBegun = ({ starts }: PublicWarningLater) =>
    Date.parse(starts) <= now;
  const started = feed.groups.flatMap((group) => group.alerts);
  // The API names only the strongest running part of a warning. When one it named has
  // ended since, a weaker part may still run: the list cannot say what is left.
  if (started.some(over)) return { status: "unavailable" };
  const later = feed.later ?? [];
  const running = [...started, ...later.filter(hasBegun).map(asRunning)]
    .filter((one) => !over(one))
    .sort(bySeverity);
  const toCome = later.filter((one) => !(hasBegun(one) || over(one)));
  const practice = [...running, ...toCome].filter((one) => !isReal(one));
  const real = running.filter(isReal);
  return {
    asOf: feed.as_of,
    // One line for one warning: of its parts that run, the strongest, as the API picks.
    inEffect: real.filter(
      (one, at) =>
        real.findIndex((other) => other.identifier === one.identifier) === at
    ),
    later: toCome.filter(isReal),
    practice: new Set(practice.map((one) => one.identifier)).size,
    status: "ok",
  };
}

/**
 * The warnings for a screen that has room for `limit` of them. The most severe one in
 * effect always has a place: a screen never names only what is still to come while
 * something is there now. The other places go to the most severe, in effect or later,
 * so that a red one for tomorrow is never cut behind yellow ones of today. Of two that
 * are equal, the one in effect stays.
 */
export function mostSevere(
  { inEffect, later }: Pick<PublicWarningsList, "inEffect" | "later">,
  limit: number
): Pick<PublicWarningsList, "inEffect" | "later"> & {
  more: number;
  moreInEffect: number;
} {
  const first: PublicWarning[] = [...inEffect].sort(bySeverity).slice(0, 1);
  const rest = [...inEffect, ...later]
    .filter((one) => !first.includes(one))
    .sort(bySeverity);
  const shown = new Set([...first, ...rest].slice(0, limit));
  const kept = inEffect.filter((one) => shown.has(one));
  return {
    inEffect: kept,
    later: later.filter((one) => shown.has(one)),
    more: inEffect.length + later.length - shown.size,
    moreInEffect: inEffect.length - kept.length,
  };
}

/** What a screen knows: the last list that could be read, and whether it is the present one. */
export interface PublicWarningsKnown {
  current: boolean;
  last: PublicWarningsList | null;
}

/**
 * Whether the list on the screen may not be the present one: the screen got no answer,
 * or by this browser's clock the list itself is old. A page that comes back after a
 * sleep, or a copy kept on the way, holds the list of then.
 */
export function inDoubt(
  { last }: PublicWarningsKnown,
  unanswered: boolean,
  now: number
): boolean {
  return unanswered || (last !== null && now - Date.parse(last.asOf) > OLD_MS);
}

/**
 * Whether an answer holds older news than what the screen has. Its own time says so,
 * also of an answer that was asked for later: it may be a copy kept on the way. Where
 * the times cannot say (the same, unreadable, or not yet come), the answer to the read
 * asked for last stands: `late` says that a later one has answered already.
 */
export function isOlderNews(
  made: string,
  shown: string,
  late: boolean
): boolean {
  const next = Date.parse(made);
  const kept = Date.parse(shown);
  const cannotSay =
    next === kept ||
    !Number.isFinite(next - kept) ||
    kept - Date.now() > FUTURE_SKEW_MS;
  return cannotSay ? late : next < kept;
}

/** An answer without the list (an older server) counts as a failed read. */
export function learn(
  known: PublicWarningsKnown | null,
  read: PublicWarningsRead | undefined,
  late = false
): PublicWarningsKnown {
  if (read?.status !== "ok") {
    // A failure that a later answer has overtaken says nothing.
    return late && known
      ? known
      : { current: false, last: known?.last ?? null };
  }
  if (known?.last && isOlderNews(read.asOf, known.last.asOf, late)) {
    return known;
  }
  return { current: true, last: read };
}
