import "server-only";
import type { AerodromeWeatherPublic } from "@barrelsgd/api-client";
import { aerodromeWeatherPublicSchema } from "@barrelsgd/api-client";
import { endpoint } from "@/lib/products";
import { reportReadError } from "@/lib/report-read-error";

export type AerodromeWeatherResult =
  | { status: "ok"; weather: AerodromeWeatherPublic }
  | { status: "unavailable"; weather: null };

/**
 * The current TAF and METAR of Maurice Bishop International as issued, and the
 * AI summary when FastAPI has it switched on (`summary` is null otherwise, and
 * the page then shows the reports alone). "unavailable" is never presented as
 * "no report".
 */
// One shared fetch a minute: page views never reach FastAPI's per-address
// limit, so visitors cannot exhaust it and blank the reports for everyone.
const AERODROME_WEATHER_REVALIDATE_SECONDS = 60;

export async function fetchAerodromeWeather(): Promise<AerodromeWeatherResult> {
  try {
    const response = await fetch(endpoint("aerodrome-weather", "aviationmet"), {
      next: { revalidate: AERODROME_WEATHER_REVALIDATE_SECONDS },
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable", weather: null };
    const parsed = aerodromeWeatherPublicSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-aerodrome-weather-contract");
      return { status: "unavailable", weather: null };
    }
    return { status: "ok", weather: parsed.data };
  } catch (error) {
    reportReadError(error, "gms-aerodrome-weather");
    return { status: "unavailable", weather: null };
  }
}
