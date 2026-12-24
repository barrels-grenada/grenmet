import type {
  OpsLogCategoryPublic,
  OpsLogEntryPublic,
  OpsLogPublic,
} from "@barrelsgd/api-client";
import { airportName } from "@/lib/report-format";

/** The airports Grenada has; a log can name another one. */
export const GRENADA_AIRPORTS = ["TGPY", "TGPZ"];

export interface AirportChoices {
  /** The one every open log names, and the logs that say so; null leaves it open. */
  known: { code: string; from: string } | null;
  options: { code: string; name: string }[];
}

/**
 * The airports a new incident can name, taken from the ops logs. Null when no
 * log names one: the organisation then has nothing to do with an airport.
 */
export function incidentAirports(
  logs: Pick<OpsLogPublic, "airport" | "name">[]
): AirportChoices | null {
  const named = new Set(logs.flatMap(({ airport }) => airport ?? []));
  if (named.size === 0) return null;
  const [only] = named;
  const all = logs.every(({ airport }) => airport === only);
  return {
    known:
      only && all
        ? { code: only, from: logs.map(({ name }) => name).join(", ") }
        : null,
    options: [...new Set([...GRENADA_AIRPORTS, ...named])].map((code) => ({
      code,
      name: airportName(code),
    })),
  };
}

export interface Choice {
  id: string;
  name: string;
}

/** The open categories of a log, each named with the ones it stands under. */
export function categoryChoices(
  categories: Pick<
    OpsLogCategoryPublic,
    "archived_at" | "id" | "name" | "parent_id"
  >[]
): Choice[] {
  const byId = new Map(categories.map((one) => [one.id, one]));
  const choices: Choice[] = [];
  for (const { id } of categories) {
    const names: string[] = [];
    let at = byId.get(id);
    // An archived parent closes what stands under it; the length stops a loop.
    while (at && !at.archived_at && names.length < categories.length) {
      names.unshift(at.name);
      at = at.parent_id ? byId.get(at.parent_id) : undefined;
    }
    if (!at) choices.push({ id, name: names.join(" / ") });
  }
  return choices.sort((a, b) => a.name.localeCompare(b.name));
}

/** Every category by id, with the ones it stands under: old entries keep theirs. */
export function categoryNames(
  categories: Pick<OpsLogCategoryPublic, "id" | "name" | "parent_id">[]
): Record<string, string> {
  const byId = new Map(categories.map((one) => [one.id, one]));
  const found: Record<string, string> = {};
  for (const { id } of categories) {
    const names: string[] = [];
    let at = byId.get(id);
    // The length stops a loop.
    while (at && names.length < categories.length) {
      names.unshift(at.name);
      at = at.parent_id ? byId.get(at.parent_id) : undefined;
    }
    found[id] = names.join(" / ");
  }
  return found;
}

/** The category of an entry in words; empty when it has none. */
export function entryCategory(
  entry: Pick<OpsLogEntryPublic, "category_id">,
  names: Record<string, string>
): string {
  if (!entry.category_id) return "";
  return names[entry.category_id] ?? "category not known just now";
}

const PLACES = 30;

/** Places written on earlier entries, the most used first. Never of a private one. */
export function usedPlaces(
  entries: Pick<OpsLogEntryPublic, "location" | "private">[]
): string[] {
  const found = new Map<string, { count: number; name: string }>();
  for (const { location, private: hidden } of entries) {
    const name = location?.trim();
    if (!name || hidden) continue;
    const key = name.toLowerCase();
    const known = found.get(key);
    if (known) known.count += 1;
    else found.set(key, { count: 1, name });
  }
  return [...found.values()]
    .sort((a, b) => b.count - a.count || a.name.localeCompare(b.name))
    .slice(0, PLACES)
    .map(({ name }) => name);
}
