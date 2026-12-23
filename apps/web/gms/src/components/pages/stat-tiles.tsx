import type { ReactNode } from "react";

export interface Stat {
  /** Text, or a `Measure` that follows the unit switch. */
  detail?: ReactNode;
  label: string;
  /** Text, or a `Measure` that follows the unit switch. */
  value: ReactNode;
}

/** Small figure grid: station counts, normals, totals. Shown at once, no scroll reveal (owner decision, #1408). */
export function StatTiles({ stats }: { stats: readonly Stat[] }) {
  return (
    <div className="grid grid-cols-2 gap-2 lg:grid-cols-4 lg:gap-3">
      {stats.map((stat) => (
        <div
          className="rounded-gm-card border-gm-border bg-background flex flex-col gap-0.5 border p-3 lg:gap-1 lg:p-5"
          key={stat.label}
        >
          <p className="text-gm-text-muted text-label leading-label font-bold tracking-wider uppercase">
            {stat.label}
          </p>
          <p className="font-gm-display text-gm-heading text-heading-base leading-heading-base lg:text-heading-lg lg:leading-heading-lg font-bold tabular-nums">
            {stat.value}
          </p>
          {stat.detail && (
            <p className="text-body text-gm-text-secondary leading-body">
              {stat.detail}
            </p>
          )}
        </div>
      ))}
    </div>
  );
}
