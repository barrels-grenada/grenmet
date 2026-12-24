"use client";

import type { CaseRiskGridPublic } from "@barrelsgd/api-client";
import type { KeyboardEvent } from "react";
import { useId, useRef, useState } from "react";
import { BAND_LOOK, RiskTable } from "@/components/safety/risk-table";
import { useNewGrid } from "@/components/safety/safety-form";
import { BANDS, likelihoodMeaning, severityMeaning } from "@/lib/safety/words";

const MOVES: Record<string, readonly [number, number]> = {
  ArrowDown: [1, 0],
  ArrowLeft: [0, -1],
  ArrowRight: [0, 1],
  ArrowUp: [-1, 0],
};

/**
 * The grid as one group of radio buttons, one for each square. It is one stop
 * for the Tab key, and the arrows move the way they point. With scripts off the
 * arrows still walk through the squares in reading order.
 */
export function RiskPicker({ grid: first }: { grid: CaseRiskGridPublic }) {
  const grid = useNewGrid() ?? first;
  const [picked, setPicked] = useState<string>();
  const radios = useRef(new Map<string, HTMLInputElement>());
  const hint = useId();

  function move(
    event: KeyboardEvent<HTMLInputElement>,
    row: number,
    column: number
  ) {
    const step = MOVES[event.key];
    if (!step || event.altKey || event.ctrlKey || event.metaKey) return;
    event.preventDefault();
    const next = radios.current.get(`${row + step[0]}.${column + step[1]}`);
    next?.focus();
    next?.click();
  }

  const likelihood = grid.likelihoods.find(
    (l) => String(l.value) === picked?.slice(0, 1)
  );
  const severity = grid.severities.find((s) => s.code === picked?.slice(1));
  const band = picked ? grid.cells[picked] : undefined;

  return (
    <fieldset aria-describedby={hint} className="min-w-0">
      <input name="grid" type="hidden" value={grid.updated_at ?? ""} />
      <legend className="text-sm font-medium">
        How likely is it, and how bad could it be?
      </legend>
      <p className="text-muted-foreground mb-2 text-sm" id={hint}>
        Choose one square. The rows are likelihood, the columns severity.
      </p>
      <RiskTable
        caption="Risk grid: likelihood against severity"
        cell={({ band: here, column, index, row }) => {
          const l = grid.likelihoods[row];
          const s = grid.severities[column];
          return (
            <label
              className={`has-checked:ring-ring has-focus-visible:outline-ring relative flex min-h-12 cursor-pointer flex-col items-center justify-center rounded-md border text-xs has-checked:font-bold has-checked:ring-3 has-focus-visible:outline-3 has-focus-visible:outline-offset-2 ${BAND_LOOK[here].surface}`}
            >
              <input
                aria-label={`${index}. Likelihood ${l?.value}, ${l?.label}. Severity ${s?.code}, ${s?.label}. ${BANDS[here].name}.`}
                className="absolute inset-0 size-full cursor-pointer opacity-0"
                name="risk"
                onChange={() => setPicked(index)}
                onKeyDown={(event) => move(event, row, column)}
                ref={(element) => {
                  const key = `${row}.${column}`;
                  if (element) radios.current.set(key, element);
                  else radios.current.delete(key);
                }}
                required
                type="radio"
                value={`${index}.${here}`}
              />
              <span aria-hidden="true" className="tabular-nums">
                {index}
              </span>
              <span aria-hidden="true" className="hidden lg:block">
                {BANDS[here].name}
              </span>
              <span aria-hidden="true" className="lg:hidden">
                {BAND_LOOK[here].icon}
              </span>
            </label>
          );
        }}
        grid={grid}
      />
      <div aria-live="polite" className="mt-2 min-h-11 text-sm">
        {likelihood && severity && band ? (
          <p>
            <strong>
              {picked}, {BANDS[band].name.toLowerCase()}.
            </strong>{" "}
            {likelihood.label}
            {likelihoodMeaning(grid, likelihood.value)
              ? `: ${likelihoodMeaning(grid, likelihood.value)}`
              : "."}{" "}
            {severity.label}
            {severityMeaning(grid, severity.code)
              ? `: ${severityMeaning(grid, severity.code)}`
              : "."}{" "}
            {BANDS[band].meaning}
          </p>
        ) : null}
      </div>
    </fieldset>
  );
}
