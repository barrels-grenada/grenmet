import "server-only";

import { qmsMetricsSchema } from "@barrelsgd/api-client";
import { readRegister } from "@/lib/register-read";

const DAY = /^\d{4}-\d{2}-\d{2}$/u;

export interface QmsRange {
  end?: string;
  start?: string;
}

/** Keeps only well-formed `YYYY-MM-DD` values; FastAPI validates the range itself. */
export function cleanRange(input: {
  end?: string | string[];
  start?: string | string[];
}): QmsRange {
  const pick = (value: string | string[] | undefined) =>
    typeof value === "string" && DAY.test(value) ? value : undefined;
  return { end: pick(input.end), start: pick(input.start) };
}

/**
 * QMS metrics from FastAPI (`GET /eregister/org/qms-metrics`, key
 * `eregister.qms.read`). A refusal comes back as a sentence for the page.
 */
export function loadQmsMetrics(range: QmsRange = {}) {
  const query: Record<string, string> = {};
  if (range.start) query.start = range.start;
  if (range.end) query.end = range.end;
  return readRegister("/eregister/org/qms-metrics", {
    parse: (body) => qmsMetricsSchema.parse(body),
    query,
    refusals: {
      422: "Choose a valid range: up to 366 days, start before end.",
    },
    what: "quality metrics",
  });
}
