import "server-only";
import type {
  EarthquakesResponse,
  NaturalEventsResponse,
  SpaceWeatherResponse,
} from "@barrelsgd/api-client";
import {
  earthquakesResponseSchema,
  naturalEventsResponseSchema,
  spaceWeatherResponseSchema,
} from "@barrelsgd/api-client";
import type { ZodType } from "zod";
import { endpoint } from "@/lib/products";
import { reportReadError } from "@/lib/report-read-error";

const HAZARD_REVALIDATE_SECONDS = 300;

/** `ok` carries a feed that answered (its lists may be empty); anything else is `unavailable`. */
export type HazardFeedResult<T> =
  | { status: "ok"; data: T }
  | { status: "unavailable" };

/**
 * Read one public environment feed. `available: false` (the feed is switched
 * off or has never fetched), any failure and a response that breaks the
 * contract are all "unavailable"; this never returns sample figures. A fresh
 * fetch with nothing to list stays "ok" so the page can say it is quiet.
 */
async function readFeed<T extends { available: boolean }>(
  path: string,
  schema: ZodType<T>,
  params: Record<string, string>,
  tag: string
): Promise<HazardFeedResult<T>> {
  try {
    const url = endpoint(path, "environment");
    for (const [key, value] of Object.entries(params)) {
      url.searchParams.set(key, value);
    }
    const response = await fetch(url, {
      next: { revalidate: HAZARD_REVALIDATE_SECONDS },
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable" };
    const parsed = schema.safeParse(await response.json());
    if (!parsed.success) {
      reportReadError(parsed.error, `${tag}-contract`);
      return { status: "unavailable" };
    }
    if (!parsed.data.available) return { status: "unavailable" };
    return { status: "ok", data: parsed.data };
  } catch (error) {
    reportReadError(error, tag);
    return { status: "unavailable" };
  }
}

/** USGS earthquakes of magnitude 4 and above within 500 km of Grenada, last 30 days. */
export function fetchEarthquakes(): Promise<
  HazardFeedResult<EarthquakesResponse>
> {
  return readFeed(
    "earthquakes",
    earthquakesResponseSchema as unknown as ZodType<EarthquakesResponse>,
    { days: "30", limit: "25" },
    "gms-earthquakes"
  );
}

/** NASA EONET natural events within 1000 km of Grenada. */
export function fetchNaturalEvents(): Promise<
  HazardFeedResult<NaturalEventsResponse>
> {
  return readFeed(
    "natural-events",
    naturalEventsResponseSchema as unknown as ZodType<NaturalEventsResponse>,
    { days: "30", limit: "25" },
    "gms-natural-events"
  );
}

/** NOAA SWPC space weather scales and the last two days of alerts. */
export function fetchSpaceWeather(): Promise<
  HazardFeedResult<SpaceWeatherResponse>
> {
  return readFeed(
    "space-weather",
    spaceWeatherResponseSchema as unknown as ZodType<SpaceWeatherResponse>,
    { hours: "48", limit: "10" },
    "gms-space-weather"
  );
}
