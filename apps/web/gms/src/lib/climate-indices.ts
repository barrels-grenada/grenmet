import "server-only";
import type {
  ClimateIndicesRecordYear,
  ClimateIndicesYear,
} from "@barrelsgd/api-client";
import { climateIndicesResponseSchema } from "@barrelsgd/api-client";
import { cache } from "react";
import { endpoint } from "@/lib/products";
import { reportError } from "@/lib/report-error";

const REVALIDATE_SECONDS = 900;

export type ClimateIndicesResult =
  | {
      status: "ok";
      data: ClimateIndicesYear;
      years: ClimateIndicesRecordYear[] | null;
    }
  | { status: "no-data"; years: ClimateIndicesRecordYear[] | null }
  | { status: "unavailable" };

/**
 * Grenada climate indices for a year (FastAPI `eregister/public/climate-indices`,
 * #992). A year with no register data is "no-data"; any failure or a response
 * that breaks the contract is "unavailable". Never returns sample figures.
 */
export const fetchClimateIndices = cache(async function fetchClimateIndices(
  year: number
): Promise<ClimateIndicesResult> {
  try {
    const url = endpoint("climate-indices", "eregister");
    url.searchParams.set("year", String(year));
    const response = await fetch(url, {
      next: { revalidate: REVALIDATE_SECONDS },
      credentials: "omit",
      redirect: "error",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable" };
    const parsed = climateIndicesResponseSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportError(parsed.error, "gms-climate-indices-contract");
      return { status: "unavailable" };
    }
    const climate = parsed.data.climate;
    const years = (parsed.data.years ?? null) as
      | ClimateIndicesRecordYear[]
      | null;
    return climate
      ? { status: "ok", data: climate as ClimateIndicesYear, years }
      : { status: "no-data", years };
  } catch (error) {
    reportError(error, "gms-climate-indices");
    return { status: "unavailable" };
  }
});
