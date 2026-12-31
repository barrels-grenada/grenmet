import "server-only";
import type {
  ClimateIndicesRecordYear,
  ClimateIndicesYear,
} from "@barrelsgd/api-client";
import { climateIndicesResponseSchema } from "@barrelsgd/api-client";
import { endpoint } from "@/lib/products";
import { reportReadError } from "@/lib/report-read-error";

const COMPLETE_MS = 15 * 60_000;
const RETRY_MS = 15_000;

export type ClimateIndicesResult =
  | {
      status: "ok";
      data: ClimateIndicesYear;
      years: ClimateIndicesRecordYear[] | null;
    }
  | { status: "no-data"; years: ClimateIndicesRecordYear[] | null }
  | { status: "unavailable" };

async function askClimateIndices(year: number): Promise<ClimateIndicesResult> {
  try {
    const url = endpoint("climate-indices", "eregister");
    url.searchParams.set("year", String(year));
    const response = await fetch(url, {
      // The validated answer is kept in `memories`, not the response.
      cache: "no-store",
      credentials: "omit",
      redirect: "manual",
      signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) return { status: "unavailable" };
    const parsed = climateIndicesResponseSchema.safeParse(
      await response.json()
    );
    if (!parsed.success) {
      reportReadError(parsed.error, "gms-climate-indices-contract");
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
    reportReadError(error, "gms-climate-indices");
    return { status: "unavailable" };
  }
}

interface Memory {
  nextReadAt: number;
  /** The last good answer; "unavailable" until there is one. */
  result: ClimateIndicesResult;
  /** The read in progress, shared by every view that waits for it. */
  running?: Promise<ClimateIndicesResult>;
}

/**
 * One entry per year, shared by all visitors of this server process. The page asks
 * for years from 1900 through the current one only, so it stays small.
 */
const memories = new Map<number, Memory>();

async function readInto(
  memory: Memory,
  year: number
): Promise<ClimateIndicesResult> {
  const answer = await askClimateIndices(year);
  const last = memory.result;
  let wait = RETRY_MS;
  if (answer.status !== "unavailable") {
    if (answer.years) {
      wait = COMPLETE_MS;
    } else if (last.status !== "unavailable") {
      // The series is still being calculated: show the earlier one.
      answer.years = last.years;
    }
    memory.result = answer;
  }
  memory.nextReadAt = Date.now() + wait;
  memory.running = undefined;
  return memory.result;
}

/**
 * Grenada climate indices for a year (FastAPI `eregister/public/climate-indices`,
 * #992). A year with no register data is "no-data"; any failure or a response
 * that breaks the contract is "unavailable", unless an earlier answer is known.
 * Never returns sample figures. A complete answer is read again after 15 minutes,
 * a failed one or one without the yearly series after 15 seconds.
 */
export async function fetchClimateIndices(
  year: number
): Promise<ClimateIndicesResult> {
  const memory: Memory = memories.get(year) ?? {
    nextReadAt: 0,
    result: { status: "unavailable" },
  };
  memories.set(year, memory);
  if (Date.now() < memory.nextReadAt) return memory.result;
  memory.running ??= readInto(memory, year);
  return await memory.running;
}
