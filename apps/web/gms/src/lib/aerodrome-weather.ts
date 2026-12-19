import "server-only";
import type { AerodromeWeatherPublic } from "@barrelsgd/api-client";
import { aerodromeWeatherPublicSchema } from "@barrelsgd/api-client";
import { endpoint } from "@/lib/products";
import { reportError } from "@/lib/report-error";

export type AerodromeWeatherResult =
  | { status: "ok"; weather: AerodromeWeatherPublic }
  | { status: "unavailable"; weather: null };

/**
 * The current TAF and METAR of Maurice Bishop International as issued, and the
 * AI summary when FastAPI has it switched on (`summary` is null otherwise, and
 * the page then shows the reports alone). "unavailable" is never presented as
 * "no report".
 */
export async function fetchAerodromeWeather(): Promise<AerodromeWeatherResult> {
  try {
    const response = await fetch(endpoint("aerodrome-weather", "aviationmet"), {
      cache: "no-store",
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable", weather: null };
    const parsed = aerodromeWeatherPublicSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportError(parsed.error, "gms-aerodrome-weather-contract");
      return { status: "unavailable", weather: null };
    }
    return { status: "ok", weather: parsed.data };
  } catch (error) {
    reportError(error, "gms-aerodrome-weather");
    return { status: "unavailable", weather: null };
  }
}
