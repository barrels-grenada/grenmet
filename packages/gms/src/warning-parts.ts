import type { WarningLevel, WarningSeverity } from "./warning-levels";
import { severityLevel, WARNING_SEVERITY_RANK } from "./warning-levels";

// Which part of a warning a public text shows. A warning can hold several parts (CAP
// `info` blocks): other languages, or other areas with their own level and times.
// Three questions, three answers, the same as `src/cap/leading.py` in the API; both are
// tested with `warning-parts.cases.json`:
//
// - `partInEffect`: what is in effect now? For levels, counts and maps. A page shows
//   what starts later too, with its start.
// - `partToTell`: what must a text say that is read once? The strongest part that is
//   not over, also when it starts later.
// - `partWithdrawn`: what did a Cancel end? What was in effect at that moment.
//
// An All Clear for one place never stands in front of a part that still warns.

/** The fields of a CAP text block that decide when it shows. */
export interface WarningPart {
  areas?: readonly { area_desc: string }[] | null;
  effective?: string | null;
  expires?: string | null;
  language?: string | null;
  response_types?: readonly string[] | null;
  sequence?: number;
  severity?: WarningSeverity | null;
}

type Parts<T> = readonly T[] | null | undefined;

/** No start means: since it was issued. */
const starts = (part: WarningPart) =>
  part.effective ? Date.parse(part.effective) : Number.NEGATIVE_INFINITY;

const isAllClear = (part: WarningPart) =>
  part.response_types?.includes("AllClear") ?? false;

const languageOf = (part: WarningPart) =>
  (part.language ?? "en").slice(0, 2).toLowerCase();

/** The level that a page names: an All Clear warns of nothing, whatever its severity. */
export function partLevel(part: WarningPart): WarningLevel {
  return isAllClear(part)
    ? "all-clear"
    : severityLevel(part.severity ?? "Unknown");
}

export function hasStarted(part: WarningPart, at: Date): boolean {
  return starts(part) <= at.getTime();
}

export function hasEnded(part: WarningPart, at: Date): boolean {
  return Boolean(part.expires && Date.parse(part.expires) <= at.getTime());
}

/** Parts that warn before an All Clear, then English, then the most severe. */
function strongestFirst<T extends WarningPart>(parts: readonly T[]): T[] {
  return [...parts].sort(
    (a, b) =>
      Number(isAllClear(a)) - Number(isAllClear(b)) ||
      Number(languageOf(a) !== "en") - Number(languageOf(b) !== "en") ||
      WARNING_SEVERITY_RANK[a.severity ?? "Unknown"] -
        WARNING_SEVERITY_RANK[b.severity ?? "Unknown"] ||
      (a.sequence ?? 0) - (b.sequence ?? 0)
  );
}

/** The parts that have started and are not over, the strongest first. */
function partsInEffect<T extends WarningPart>(parts: Parts<T>, now: Date): T[] {
  return strongestFirst(
    (parts ?? []).filter(
      (part) => hasStarted(part, now) && !hasEnded(part, now)
    )
  );
}

/** The strongest part in effect; null when there is none. */
export function partInEffect<T extends WarningPart>(
  parts: Parts<T>,
  now: Date
): T | null {
  return partsInEffect(parts, now)[0] ?? null;
}

/**
 * The strongest part that is not over, started or not; of a warning that is over, the
 * strongest of all.
 */
export function partToTell<T extends WarningPart>(
  parts: Parts<T>,
  now: Date
): T | null {
  const all = parts ?? [];
  const left = all.filter((part) => !hasEnded(part, now));
  return strongestFirst(left.length > 0 ? left : all)[0] ?? null;
}

/**
 * The strongest part that warned at `at`, the moment of the Cancel; of a warning
 * cancelled before its start, the part it would have started with.
 */
export function partWithdrawn<T extends WarningPart>(
  parts: Parts<T>,
  at: Date
): T | null {
  return (
    partsInEffect(parts, at).find((part) => !isAllClear(part)) ??
    partToTell(parts, at)
  );
}

/**
 * The part that the page of one warning opens with: what is in effect, else what
 * comes. A warning that has ended keeps showing what was in effect at its end.
 */
export function partOnPage<T extends WarningPart>(
  warning: { expired_at?: string | null; info?: Parts<T> },
  now: Date
): T | null {
  const ended = endOf(warning, now);
  return ended
    ? partWithdrawn(warning.info, ended)
    : (partInEffect(warning.info, now) ?? partToTell(warning.info, now));
}

/** The moment to read the parts of a warning at: its end, or null while it runs. */
function endOf(
  warning: { expired_at?: string | null },
  now: Date
): Date | null {
  const ended = warning.expired_at ? new Date(warning.expired_at) : null;
  return ended && ended.getTime() <= now.getTime() ? ended : null;
}

/** The other parts for the page of one warning, at the same moment as `partOnPage`. */
export function otherPartsOnPage<T extends WarningPart>(
  warning: { expired_at?: string | null; info?: Parts<T> },
  now: Date
): T[] {
  return otherParts(
    warning.info,
    partOnPage(warning, now),
    endOf(warning, now) ?? now
  );
}

/**
 * The parts beside `shown` that are not over. A translation is not one: another
 * language with the areas, level and times of a part that is there already. When the
 * names of the areas differ it may be another warning, so both are told.
 */
export function otherParts<T extends WarningPart>(
  parts: Parts<T>,
  shown: T | null,
  now: Date
): T[] {
  const known = shown ? [shown] : [];
  const others: T[] = [];
  const left = (parts ?? []).filter(
    (part) => part !== shown && !hasEnded(part, now)
  );
  for (const part of strongestFirst(left)) {
    if (!known.some((other) => translates(part, other))) {
      known.push(part);
      others.push(part);
    }
  }
  return others;
}

function translates(part: WarningPart, other: WarningPart): boolean {
  return (
    languageOf(part) !== languageOf(other) &&
    part.severity === other.severity &&
    (part.effective ?? null) === (other.effective ?? null) &&
    (part.expires ?? null) === (other.expires ?? null) &&
    areasOf(part) === areasOf(other)
  );
}

const areasOf = (part: WarningPart) =>
  [
    ...new Set(
      (part.areas ?? []).map((area) => area.area_desc.trim().toLowerCase())
    ),
  ]
    .sort()
    .join("|");

/**
 * The warning that a Cancel message ended: the first that it names. It also names the
 * messages that were replaced before (#913); those were not cancelled. Null for every
 * other message.
 */
export function cancelledWarning(message: {
  identifier: string;
  msg_type: string;
  references?: readonly { identifier: string; sequence: number }[];
}): string | null {
  if (message.msg_type !== "Cancel") {
    return null;
  }
  const [first] = (message.references ?? [])
    .filter(({ identifier }) => identifier !== message.identifier)
    .sort((a, b) => a.sequence - b.sequence);
  return first?.identifier ?? null;
}
