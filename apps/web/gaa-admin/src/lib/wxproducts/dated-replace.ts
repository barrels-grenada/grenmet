import type { AstronomyResponse, TidesResponse } from "@barrelsgd/api-client";
import type { ProductField, ProductValues } from "@barrelsgd/gms/products";
import { parameterKey, TIDE_SLOTS } from "@barrelsgd/gms/products";
import type { AlmanacFill, TideFill } from "./almanac-fill";
import { almanacFill, readableDate, tideFill } from "./almanac-fill";

/**
 * "Fill again" on a saved product whose date moved (issue #1197). Nobody stored
 * where a value came from, so the table is asked for the old date too: a value
 * that equals the old table's came from the table and may be replaced; any
 * other was typed and stays. Pure functions: the button reads, the desk writes.
 */

/** The date each older value belongs to, by field key. */
export type OlderDates = Record<string, string>;

export const TYPED_TIDES =
  "These tides do not come from the table, so they stay. Clear them to fill.";
export const TIDE_OF_THIS_DATE =
  "A tide was typed for this date, so these tides stay. Clear them to fill.";

export function oldestDate(older: OlderDates): string | null {
  return Object.values(older).sort()[0] ?? null;
}

export function distinctDates(older: OlderDates): string[] {
  return [...new Set(Object.values(older))].sort();
}

export interface Replacing {
  /** Keys the fill may overwrite although they have a value. */
  replace: string[];
}

export function almanacReplace({
  date,
  fields,
  astronomy,
  older,
  readings,
  values,
}: {
  date: string;
  fields: readonly ProductField[];
  astronomy: AstronomyResponse;
  older: OlderDates;
  /** The almanac read for each older date. */
  readings: Partial<Record<string, AstronomyResponse>>;
  values: ProductValues;
}): AlmanacFill & Replacing {
  const next = almanacFill({ date, fields, astronomy });
  const patch = { ...next.patch };
  const replace: string[] = [];
  const kept: string[] = [];
  for (const field of fields) {
    const was = older[field.key];
    const reading = was ? readings[was] : undefined;
    if (!(was && reading && (values[field.key] ?? "").trim())) continue;
    const before = almanacFill({
      date: was,
      fields: [field],
      astronomy: reading,
    }).patch[field.key];
    if (before === values[field.key]) {
      replace.push(field.key);
      patch[field.key] = next.patch[field.key] ?? "";
    } else kept.push(field.label);
  }
  const notes = kept.length
    ? [...next.notes, `Kept as typed: ${kept.join(", ")}.`]
    : next.notes;
  return { notes, patch, replace };
}

function rowKey(type: string, time: string, height: string): string {
  const metres = Number(height);
  return `${type}|${time}|${height.trim() && Number.isFinite(metres) ? metres.toFixed(2) : height.trim()}`;
}

function rowsOf(
  prefix: string,
  read: (key: string) => string | undefined
): string[] {
  return TIDE_SLOTS.flatMap((slot) => {
    const part = (name: string) =>
      read(parameterKey(prefix, `tide${slot}${name}`))?.trim() ?? "";
    const [type, time, height] = [part("Type"), part("Time"), part("Height")];
    return type || time || height ? [rowKey(type, time, height)] : [];
  });
}

export function tideReplace({
  date,
  fields,
  prefix,
  tides,
  marine,
  values,
  older,
  readings,
}: {
  date: string;
  fields: readonly ProductField[];
  prefix: string;
  tides: TidesResponse;
  marine: boolean;
  values: ProductValues;
  older: OlderDates;
  /** The tide table read for each older date. */
  readings: Partial<Record<string, TidesResponse>>;
}): TideFill & Replacing {
  const kept = (note: string) => ({
    notes: [note],
    patch: {},
    replace: [],
    rows: 0,
    summary: [],
  });
  // The tides go together, so one that was typed for the new date keeps them all.
  if (fields.some(({ key }) => (values[key] ?? "").trim() && !older[key]))
    return kept(TIDE_OF_THIS_DATE);
  const oldDates = distinctDates(older);
  const before = oldDates.flatMap((was) => {
    const reading = readings[was];
    if (!reading) return [];
    const { patch } = tideFill({
      date: was,
      fields,
      prefix,
      tides: reading,
      marine,
      values: {},
    });
    return rowsOf(prefix, (key) => patch[key]);
  });
  const now = rowsOf(prefix, (key) => values[key]);
  if (!now.some((row) => before.includes(row))) return kept(TYPED_TIDES);
  // One unit: a single row of the old table is enough to replace them all.
  const next = tideFill({ date, fields, prefix, tides, marine, values: {} });
  const patch: ProductValues = {
    ...Object.fromEntries(fields.map(({ key }) => [key, ""])),
    ...next.patch,
  };
  const changed =
    now.some((row) => !before.includes(row)) || before.length > now.length;
  const was = oldDates[0];
  return {
    ...next,
    notes: [
      ...next.notes,
      ...(changed && was
        ? [`Your change to the tides was for ${readableDate(was)}.`]
        : []),
    ],
    patch,
    replace: Object.keys(patch),
  };
}
