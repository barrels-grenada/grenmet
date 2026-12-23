import "server-only";
import type {
  ClimateIndicesRecordYear,
  ClimateIndicesYear,
} from "@barrelsgd/api-client";
import { climateIndicesResponseSchema } from "@barrelsgd/api-client";
import { unstable_cache } from "next/cache";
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

/** An answer that is shown but never kept: the cache stores only returns. */
class NotKept extends Error {
  readonly result: ClimateIndicesResult;

  constructor(result: ClimateIndicesResult) {
    super("climate indices answer not kept");
    this.result = result;
  }
}

async function askClimateIndices(year: number): Promise<ClimateIndicesResult> {
  try {
    const url = endpoint("climate-indices", "eregister");
    url.searchParams.set("year", String(year));
    const response = await fetch(url, {
      // The validated answer is kept by `keptAnswer`, not the response.
      cache: "no-store",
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
}

/**
 * Shared by all visitors for 15 minutes. The API marks an answer without the
 * yearly series as short-lived (it is still being calculated), so such an
 * answer is not kept, and a kept complete one is not replaced by it.
 */
const keptAnswer = unstable_cache(
  async (year: number) => {
    const result = await askClimateIndices(year);
    if (result.status === "unavailable" || result.years === null) {
      throw new NotKept(result);
    }
    return result;
  },
  ["gms-climate-indices"],
  { revalidate: REVALIDATE_SECONDS }
);

async function readYear(year: number): Promise<ClimateIndicesResult> {
  try {
    return await keptAnswer(year);
  } catch (error) {
    if (error instanceof NotKept) return error.result;
    reportError(error, "gms-climate-indices");
    return { status: "unavailable" };
  }
}

/**
 * Grenada climate indices for a year (FastAPI `eregister/public/climate-indices`,
 * #992). A year with no register data is "no-data"; any failure or a response
 * that breaks the contract is "unavailable". Never returns sample figures.
 * A year before the first recorded one is "no-data" without being read, so old
 * links do not use up the API's shared request limit.
 */
export const fetchClimateIndices = cache(async function fetchClimateIndices(
  year: number,
  currentYear: number
): Promise<ClimateIndicesResult> {
  if (year === currentYear) return readYear(year);

  // The current year's answer carries the series, which starts the record.
  const latest = await readYear(currentYear);
  const years = latest.status === "unavailable" ? null : latest.years;
  const first = years?.[0];
  if (first && year < first.year) return { status: "no-data", years };
  return readYear(year);
});
