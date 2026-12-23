import type { WarningSeverity } from "./warning-levels";
import { WARNING_SEVERITY_RANK } from "./warning-levels";

// Which part of a warning a public text shows. A warning can hold several parts (CAP
// `info` blocks): other languages, or other areas with their own level and times.
// Three questions, three answers, the same as `src/cap/leading.py` in the API; both are
// tested with `warning-parts.cases.json`:
//
// - `partInEffect`: what is in effect now? For lists, levels, counts and maps.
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

const BETWEEN_PLACES = /\s*(?:[,;&]|\band\b)\s*/iu;

/** No start means: since it was issued. */
const starts = (part: WarningPart) =>
  part.effective ? Date.parse(part.effective) : Number.NEGATIVE_INFINITY;

const isAllClear = (part: WarningPart) =>
  part.response_types?.includes("AllClear") ?? false;

const languageOf = (part: WarningPart) =>
  (part.language ?? "en").slice(0, 2).toLowerCase();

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

/**
 * The parts that have started and are not over, the strongest first. `standingIn`
 * holds the ids of the parts that show before their start (`partsStandingIn`).
 */
export function partsInEffect<T extends WarningPart & { id?: string }>(
  parts: Parts<T>,
  now: Date,
  standingIn: ReadonlySet<string> = new Set()
): T[] {
  return strongestFirst(
    (parts ?? []).filter(
      (part) =>
        (hasStarted(part, now) || standingIn.has(part.id ?? "")) &&
        !hasEnded(part, now)
    )
  );
}

/** The strongest part in effect; null when there is none. */
export function partInEffect<T extends WarningPart & { id?: string }>(
  parts: Parts<T>,
  now: Date,
  standingIn?: ReadonlySet<string>
): T | null {
  return partsInEffect(parts, now, standingIn)[0] ?? null;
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
 * language with the level and times of a part that is there already.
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
    (part.expires ?? null) === (other.expires ?? null)
  );
}

/** The names of the areas, one by one: "North, South" names two places. */
function placesOf(parts: readonly WarningPart[]): Set<string> {
  return new Set(
    parts.flatMap((part) => {
      const names = (part.areas ?? [])
        .map((area) => area.area_desc.toLowerCase())
        .join(",")
        .split(BETWEEN_PLACES)
        .filter(Boolean);
      // A part without an area is about one place without a name.
      return names.length > 0 ? names : [""];
    })
  );
}

/**
 * The parts of an Update that show before their own start. `replaced` are the parts
 * that people saw at `at`, the moment at which the Update replaced their warning. A
 * later part shows from then on when a place of it had that warning and no part of the
 * Update is or was there sooner. So no place loses its warning at the change, and none
 * gets it back between two periods.
 */
export function partsStandingIn<T extends WarningPart>(
  parts: Parts<T>,
  replaced: readonly WarningPart[],
  at: Date
): T[] {
  const warned = replaced.filter((part) => !isAllClear(part));
  if (warned.length === 0) {
    return [];
  }
  const left = (parts ?? []).filter((part) => !hasEnded(part, at));
  const running = left.filter((part) => hasStarted(part, at));
  const waiting = left.filter((part) => !hasStarted(part, at));
  const hadWarning = placesOf(warned);
  return waiting.filter((part) => {
    const taken = placesOf([
      ...running,
      ...waiting.filter((other) => starts(other) < starts(part)),
    ]);
    const places = [...placesOf([part])].filter((name) => !taken.has(name));
    // Nothing of the Update is in effect: its first parts take over, also when their
    // places have other names.
    return running.length === 0
      ? places.length > 0
      : places.some((name) => hadWarning.has(name));
  });
}
