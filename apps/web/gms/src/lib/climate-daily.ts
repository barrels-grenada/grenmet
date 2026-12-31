import "server-only";
import type { ClimateDailyResponse } from "@barrelsgd/api-client";
import { climateDailyResponseSchema } from "@barrelsgd/api-client";
import { cache } from "react";
import { endpoint } from "@/lib/products";
import { reportReadError } from "@/lib/report-read-error";

/** The point the public pages use: St George's, the capital. */
export const CLIMATE_POINT = "st-georges";
export const CLIMATE_DAYS = 14;
const CLIMATE_REVALIDATE_SECONDS = 3600;

export type ClimateDailyResult =
  | { status: "ok"; data: ClimateDailyResponse }
  | { status: "unavailable" };

/**
 * NASA POWER daily rainfall and solar series (FastAPI `environment/public/climate-daily`).
 * `available: false`, any failure or a response that breaks the contract is
 * "unavailable"; this never returns sample figures.
 */
export const fetchClimateDaily = cache(async function fetchClimateDaily(
  point: string = CLIMATE_POINT,
  days: number = CLIMATE_DAYS
): Promise<ClimateDailyResult> {
  try {
    const url = endpoint("climate-daily", "environment");
    url.searchParams.set("point", point);
    url.searchParams.set("days", String(days));
    const response = await fetch(url, {
      // Data Cache, as almanac.ts: a day of rainfall changes slowly, and every
      // page view must not call the API (60 a minute per visitor, #4222).
      next: { revalidate: CLIMATE_REVALIDATE_SECONDS },
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable" };
    const parsed = climateDailyResponseSchema.safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-climate-daily-contract");
      return { status: "unavailable" };
    }
    const data = parsed.data as ClimateDailyResponse;
    if (!data.available || (data.series ?? []).length === 0) {
      return { status: "unavailable" };
    }
    return { status: "ok", data };
  } catch (error) {
    reportReadError(error, "gms-climate-daily");
    return { status: "unavailable" };
  }
});
