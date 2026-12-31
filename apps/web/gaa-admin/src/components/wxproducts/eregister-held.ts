import type { RegisterObservationRead } from "@barrelsgd/api-client";
import type { StationSettings } from "./eregister-derived";
import { withDerived } from "./eregister-derived";
import { sameReading } from "./eregister-layout";

/** The record's own bookkeeping keys, never part of the observer's values. */
const BOOKKEEPING_KEYS = new Set(["source", "validation"]);

/**
 * Whether a saved record holds exactly these workbook values: every form value
 * is in the record, and the record holds no other filled-in value (for
 * example a rainfall or extremes group the form no longer has). The record's
 * bookkeeping keys (source, validation) are not compared.
 */
export function holdsValues(
  body: RegisterObservationRead["body"],
  values: Record<string, string>,
  settings?: StationSettings | null
): boolean {
  if (!body) return false;
  const shown = withDerived(values, settings);
  // A calculation may fill a blank, but must never hide an explicit change.
  for (const [name, value] of Object.entries(values)) {
    if (value !== "") shown[name] = value;
  }
  const formHasEach = Object.entries(shown).every(([name, value]) =>
    sameReading(name, body[name], value)
  );
  if (!formHasEach) return false;
  return Object.entries(body).every(
    ([name, value]) =>
      BOOKKEEPING_KEYS.has(name) ||
      value === null ||
      value === undefined ||
      value === "" ||
      sameReading(name, shown[name], value)
  );
}

/** Whether two copies of a record hold the same values; a blank is no value. */
export function sameBody(
  a: RegisterObservationRead["body"],
  b: RegisterObservationRead["body"]
): boolean {
  const names = new Set([...Object.keys(a ?? {}), ...Object.keys(b ?? {})]);
  return [...names].every((name) =>
    sameReading(name, a?.[name] ?? "", b?.[name] ?? "")
  );
}
