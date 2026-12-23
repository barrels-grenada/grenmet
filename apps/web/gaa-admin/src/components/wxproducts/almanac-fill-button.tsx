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
    values: ProductValues
  ) {
    if (source === "almanac") {
      const astronomy = await almanacGetAstronomy({
        query: { location: ALMANAC_LOCATION, from: date, to: addDays(date, 1) },
        signal,
      }).unwrap();
      return almanacFill({ date, fields, astronomy });
    }
    const tides = await almanacGetTides({
      query: { station: TIDE_STATION, from: date, to: date },
      signal,
    }).unwrap();
    return tideFill({ date, fields, prefix, tides, marine, values });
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
