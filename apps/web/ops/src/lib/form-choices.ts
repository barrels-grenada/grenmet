import type { OpsLogPublic } from "@barrelsgd/api-client";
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
