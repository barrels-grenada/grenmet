"use client";

import { almanacGetAstronomy, almanacGetTides } from "@barrelsgd/api-client";
import type { ProductValues } from "@barrelsgd/gms/products";
import {
  ALMANAC_HINT,
  ALMANAC_LOCATION,
  addDays,
  almanacFill,
  TIDE_HINT,
  TIDE_STATION,
  tideFill,
} from "@/lib/wxproducts/almanac-fill";
import type { OlderDates } from "@/lib/wxproducts/dated-replace";
import {
  almanacReplace,
  distinctDates,
  tideReplace,
} from "@/lib/wxproducts/dated-replace";
import type { FillProps } from "./dated-fill-button";
import { DatedFillButton } from "./dated-fill-button";

export function AlmanacFillButton({
  marine,
  source,
  ...props
}: FillProps & {
  marine: boolean;
  prefix: string;
  source: "almanac" | "tides";
  values: ProductValues;
}) {
  const { fields, prefix } = props;
  async function read(
    date: string,
    signal: AbortSignal,
    values: ProductValues,
    older: OlderDates
  ) {
    const was = distinctDates(older);
    if (source === "almanac") {
      const get = (day: string) =>
        almanacGetAstronomy({
          query: { location: ALMANAC_LOCATION, from: day, to: addDays(day, 1) },
          signal,
        }).unwrap();
      const [astronomy, before] = await Promise.all([
        get(date),
        Promise.all(was.map(get)),
      ]);
      if (!was.length) return almanacFill({ date, fields, astronomy });
      return almanacReplace({
        date,
        fields,
        astronomy,
        older,
        readings: Object.fromEntries(was.map((day, i) => [day, before[i]])),
        values,
      });
    }
    const get = (day: string) =>
      almanacGetTides({
        query: { station: TIDE_STATION, from: day, to: day },
        signal,
      }).unwrap();
    const [tides, before] = await Promise.all([
      get(date),
      Promise.all(was.map(get)),
    ]);
    if (!was.length)
      return tideFill({ date, fields, prefix, tides, marine, values });
    return tideReplace({
      date,
      fields,
      prefix,
      tides,
      marine,
      values,
      older,
      readings: Object.fromEntries(was.map((day, i) => [day, before[i]])),
    });
  }
  return (
    <DatedFillButton
      {...props}
      hint={source === "almanac" ? ALMANAC_HINT : TIDE_HINT}
      read={read}
      source={source === "almanac" ? "almanac" : "tide table"}
    />
  );
}
