import type { CaseRiskBand, CaseRiskGridPublic } from "@barrelsgd/api-client";
import { CircleCheck, OctagonX, TriangleAlert } from "lucide-react";
import type { ReactNode } from "react";
import { BANDS, likelihoodMeaning, severityMeaning } from "@/lib/safety/words";

/** One look for each band. The sign and the word say it; the colour only helps. */
export const BAND_LOOK: Record<
  CaseRiskBand,
  { icon: ReactNode; surface: string }
> = {
  intolerable: {
    icon: <OctagonX aria-hidden="true" className="size-4 shrink-0" />,
    surface: "border-destructive bg-destructive/20",
  },
  tolerable: {
    icon: <TriangleAlert aria-hidden="true" className="size-4 shrink-0" />,
    surface: "border-warning bg-warning/20",
  },
  acceptable: {
    icon: <CircleCheck aria-hidden="true" className="size-4 shrink-0" />,
    surface: "border-success bg-success/15",
  },
};

export function BandBadge({ band }: { band: CaseRiskBand }) {
  const { icon, surface } = BAND_LOOK[band];
  return (
    <span
      className={`inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs font-medium ${surface}`}
    >
      {icon}
      {BANDS[band].name}
    </span>
  );
}

/** The organisation's grid: likelihood down, severity across, as FastAPI orders them. */
export function RiskTable({
  caption,
  cell,
  grid,
}: {
  caption: string;
  cell: (at: {
    band: CaseRiskBand;
    column: number;
    index: string;
    row: number;
  }) => ReactNode;
  grid: CaseRiskGridPublic;
}) {
  return (
    <table className="w-full table-fixed border-separate border-spacing-1 text-sm">
      <caption className="sr-only">{caption}</caption>
      <thead>
        <tr>
          <th
            className="text-muted-foreground w-20 text-left text-xs font-normal sm:w-28"
            scope="col"
          >
            Likelihood
          </th>
          {grid.severities.map((s) => (
            <th
              className="px-0.5 pb-1 align-bottom text-xs font-medium"
              key={s.code}
              scope="col"
            >
              <span className="block text-sm font-semibold">{s.code}</span>
              <span className="sr-only lg:not-sr-only lg:hyphens-auto">
                {s.label}
              </span>
            </th>
          ))}
        </tr>
      </thead>
      <tbody>
        {grid.likelihoods.map((l, row) => (
          <tr key={l.value}>
            <th
              className="pr-1 text-left text-xs font-medium wrap-break-word"
              scope="row"
            >
              <span className="text-sm font-semibold">{l.value}</span> {l.label}
            </th>
            {grid.severities.map((s, column) => {
              const index = `${l.value}${s.code}`;
              const band = grid.cells[index];
              return (
                <td className="p-0" key={s.code}>
                  {band ? cell({ band, column, index, row }) : null}
                </td>
              );
            })}
          </tr>
        ))}
      </tbody>
    </table>
  );
}

function Levels({
  items,
  title,
}: {
  items: { key: string; label: string; meaning?: string }[];
  title: string;
}) {
  return (
    <div>
      <h4 className="text-sm font-semibold">{title}</h4>
      <dl className="mt-1 space-y-1 text-sm">
        {items.map(({ key, label, meaning }) => (
          <div className="grid grid-cols-[1.5rem_1fr]" key={key}>
            <dt className="contents">
              <span className="font-semibold tabular-nums">{key}</span>
              <span className="font-medium">{label}</span>
            </dt>
            {meaning ? (
              <dd className="text-muted-foreground col-start-2">{meaning}</dd>
            ) : null}
          </div>
        ))}
      </dl>
    </div>
  );
}

/** What each level and each band means. */
export function RiskKey({ grid }: { grid: CaseRiskGridPublic }) {
  return (
    <div className="space-y-4">
      <div className="grid gap-4 sm:grid-cols-2">
        <Levels
          items={grid.likelihoods.map((l) => ({
            key: String(l.value),
            label: l.label,
            meaning: likelihoodMeaning(grid, l.value),
          }))}
          title="How likely is it?"
        />
        <Levels
          items={grid.severities.map((s) => ({
            key: s.code,
            label: s.label,
            meaning: severityMeaning(grid, s.code),
          }))}
          title="How bad could it be?"
        />
      </div>
      <ul className="space-y-2 text-sm">
        {(["intolerable", "tolerable", "acceptable"] as const).map((band) => (
          <li
            className="flex flex-wrap items-center gap-x-2 gap-y-1"
            key={band}
          >
            <BandBadge band={band} />
            <span className="text-muted-foreground">{BANDS[band].meaning}</span>
          </li>
        ))}
      </ul>
    </div>
  );
}
