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
const BRIEF_MS = 15_000;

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
 * Shared by all visitors. After 15 minutes the next view still gets the kept
 * answer and starts a new read for the views after it. An answer without the
 * yearly series (it is still being calculated) is not kept here, and never
 * replaces a complete one.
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

/**
 * Answers without the series, for as long as the API marks them as good, so a
 * busy page does not use up the shared request limit. Per server process; the
 * page asks for years from 1900 only, so it stays small.
 */
const briefAnswers = new Map<
  number,
  { result: ClimateIndicesResult; until: number }
>();

/**
 * Grenada climate indices for a year (FastAPI `eregister/public/climate-indices`,
 * #992). A year with no register data is "no-data"; any failure or a response
 * that breaks the contract is "unavailable". Never returns sample figures.
 * Every answer carries the yearly series, so the asked year is the only read. A
 * year before the known series is asked for too: an import may have added it.
 */
export const fetchClimateIndices = cache(async function fetchClimateIndices(
  year: number
): Promise<ClimateIndicesResult> {
  const brief = briefAnswers.get(year);
  if (brief && Date.now() < brief.until) return brief.result;
  try {
    return await keptAnswer(year);
  } catch (error) {
    if (error instanceof NotKept) {
      if (error.result.status !== "unavailable") {
        briefAnswers.set(year, {
          result: error.result,
          until: Date.now() + BRIEF_MS,
        });
      }
      return error.result;
    }
    reportError(error, "gms-climate-indices");
    return { status: "unavailable" };
  }
});
