"use client";

import type { ProductField, ProductValues } from "@barrelsgd/gms/products";
import { Button } from "@barrelsgd/ui/components/ui/button";
import { useEffect, useEffectEvent, useState } from "react";
import { reportError } from "@/lib/report-error";
import {
  readableDate,
  TIDE_STANDING_NOTE,
} from "@/lib/wxproducts/almanac-fill";
import type { OlderDates } from "@/lib/wxproducts/dated-replace";
import { oldestDate } from "@/lib/wxproducts/dated-replace";

export interface FillApply {
  manual?: boolean;
  patch: ProductValues;
  prefix: string;
  /** Keys that may be overwritten although they have a value. */
  replace?: string[];
  rows: number;
}

export interface FillProps {
  automatic?: boolean;
  beginFill?: (
    fields: readonly ProductField[],
    prefix: string,
    date: string | null
  ) => {
    current: () => boolean;
    hasSuggestions: boolean;
    /** Lines for this fill, shown whatever the read answers. */
    notes: string[];
    values: ProductValues;
  };
  date: string | null;
  fields: readonly ProductField[];
  /** Values that belong to another date than the section's, with that date. */
  older?: OlderDates;
  onFill: (apply: FillApply) => string[];
  /** After a read: true when it left nothing to show (failed, dropped or empty). */
  onOutcome?: (prefix: string, found: boolean) => void;
}

interface Answer {
  notes: string[];
  patch: ProductValues;
  replace?: string[];
  rows?: number;
  summary?: string[];
}

/** What each button fills, so their names differ for a screen reader. */
const DATE_HINTS = {
  almanac: "Set the date for this day first.",
  "tide table": "Set the date for this day first.",
  register: "Set the issue date first.",
  "climate register": "Set the review month first.",
};

const FILLS = {
  almanac: "sun and moon",
  "tide table": "tides",
  register: "midday temperature",
  "climate register": "observed climate",
};

/** One read per date or explicit retry. Ordinary edits never start a read. */
export function DatedFillButton({
  automatic,
  compare,
  compareOnly,
  beginFill,
  date,
  fields,
  older,
  onFill,
  onOutcome,
  prefix,
  read,
  source,
  hint,
  values,
}: FillProps & {
  prefix: string;
  compare?: boolean;
  compareOnly?: boolean;
  read: (
    day: string,
    signal: AbortSignal,
    current: ProductValues,
    older: OlderDates
  ) => Promise<Answer>;
  source: keyof typeof FILLS;
  hint: string;
  values: ProductValues;
}) {
  const oldest = oldestDate(older ?? {});
  const [attempt, setAttempt] = useState(0);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const [lines, setLines] = useState<string[]>([]);
  const fill = useEffectEvent(async (signal: AbortSignal) => {
    const start = beginFill?.(fields, prefix, date);
    const lead = start?.notes ?? [];
    setLines(lead);
    setError("");
    setBusy(Boolean(date));
    if (!date) return;
    try {
      const result = await read(
        date,
        signal,
        start?.values ?? values,
        automatic ? {} : (older ?? {})
      );
      if (signal.aborted) return;
      if (start && !start.current()) {
        onOutcome?.(prefix, false);
        setLines([
          ...lead,
          `Not filled: the form changed while the ${source} was read. Use Fill again.`,
        ]);
        return;
      }
      const { patch, replace, rows = 0, notes, summary = [] } = result;
      onOutcome?.(prefix, Object.values(patch).some(Boolean));
      if (compareOnly || (compare && !automatic && !attempt)) return;
      const written = onFill({
        patch,
        prefix,
        replace,
        rows,
        ...(compare ? { manual: attempt > 0 } : {}),
      });
      if (written.some((key) => patch[key])) {
        setLines([...lead, hint, ...summary, ...notes]);
      } else if (written.length) {
        setLines([...lead, ...notes]);
      } else if (start?.hasSuggestions) {
        setLines([...lead, hint]);
      } else if (source === "almanac" && !Object.keys(patch).length) {
        setLines([...lead, "No almanac values for this date."]);
      } else if (notes.length) {
        setLines([...lead, ...notes]);
      } else {
        setLines([
          ...lead,
          source === "register"
            ? "Nothing to fill: the midday temperature already has a value."
            : "Nothing to fill: these fields already have values.",
        ]);
      }
    } catch (cause) {
      if (signal.aborted) return;
      reportError(cause, "wxproducts");
      onOutcome?.(prefix, false);
      setError(`The ${source} could not be read. Nothing was filled.`);
    } finally {
      if (!signal.aborted) setBusy(false);
    }
  });

  useEffect(() => {
    if (!(automatic || compare || (date && attempt))) return;
    const controller = new AbortController();
    void fill(controller.signal);
    return () => controller.abort();
  }, [automatic, attempt, compare, date]);

  if (compareOnly) return null;
  return (
    <div className="flex basis-full flex-col gap-1">
      <div className="flex flex-wrap items-center gap-2">
        <Button
          disabled={busy || !date}
          onClick={() => setAttempt((count) => count + 1)}
          size="sm"
          type="button"
          variant="outline"
        >
          {busy ? (
            `Reading the ${source}…`
          ) : (
            <>
              Fill again<span className="sr-only">: {FILLS[source]}</span>
            </>
          )}
        </Button>
        {oldest ? (
          <span className="text-muted-foreground text-xs">
            {source === "register" ? "This temperature is" : "These times are"}{" "}
            for {readableDate(oldest)}.
          </span>
        ) : null}
        {date ? null : (
          <span className="text-muted-foreground text-xs">
            {DATE_HINTS[source]}
          </span>
        )}
      </div>
      {source === "tide table" ? (
        <p className="text-muted-foreground text-xs">{TIDE_STANDING_NOTE}</p>
      ) : null}
      <div
        aria-live="polite"
        className="text-muted-foreground space-y-0.5 text-xs"
      >
        {error ? <p className="text-destructive">{error}</p> : null}
        {source !== "climate register" &&
          lines.map((line) => <p key={line}>{line}</p>)}
      </div>
    </div>
  );
}
