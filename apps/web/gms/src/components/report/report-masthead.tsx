import type { ProductKind, ProductValues } from "@barrelsgd/gms/products";
import { localDateTime, productTitle } from "@barrelsgd/gms/products";
import type { LucideIcon } from "lucide-react";
import {
  ArrowDownIcon,
  ArrowUpIcon,
  ClockIcon,
  DownloadIcon,
  EyeIcon,
  GaugeIcon,
  NavigationIcon,
  UmbrellaIcon,
  WavesIcon,
  WindIcon,
} from "lucide-react";
import { wallClockLabel } from "@/lib/clock";
import type { ReportState } from "@/lib/report-state";
import { REPORT_STATE_WORDS } from "@/lib/report-state";
import type { ReportIcon, ReportSummary } from "@/lib/report-summary";
import { swellArrow } from "@/lib/swell-arrow";

const ICONS: Record<ReportIcon, LucideIcon> = {
  chance: GaugeIcon,
  high: ArrowUpIcon,
  low: ArrowDownIcon,
  rain: UmbrellaIcon,
  swell: NavigationIcon,
  time: ClockIcon,
  visibility: EyeIcon,
  waves: WavesIcon,
  wind: WindIcon,
};

/** How far the time in force has run, in percent; null outside it. */
export function validityShare(values: ProductValues, now: Date): number | null {
  const from = localDateTime(values.validFrom ?? values.issuedAt ?? "");
  const to = localDateTime(values.validTo ?? "");
  const share = ((now.getTime() - from) / (to - from)) * 100;
  return share >= 0 && share <= 100 ? share : null;
}

function Validity({ now, values }: { now: Date; values: ProductValues }) {
  const { issuedAt, validFrom, validTo } = values;
  // Said only when it is not simply the time of issue.
  const startsLater = validFrom?.trim() && validFrom !== issuedAt;
  const sameYear = issuedAt?.slice(0, 4) === validTo?.slice(0, 4);
  const share = validityShare(values, now);
  if (!(issuedAt?.trim() || validFrom?.trim() || validTo?.trim())) return null;
  return (
    <div className="flex flex-col gap-2">
      {share !== null && (
        <div
          aria-hidden="true"
          className="bg-gm-text-inverse/25 relative h-1 rounded-full"
        >
          <span
            className="bg-gm-accent absolute inset-y-0 left-0 rounded-full"
            style={{ width: `${share}%` }}
          />
          <span
            className="bg-gm-text-inverse absolute top-1/2 size-3 -translate-1/2 rounded-full"
            style={{ left: `${share}%` }}
          />
        </div>
      )}
      <div className="text-body-sm leading-body-sm flex flex-col justify-between gap-x-6 sm:flex-row">
        {issuedAt?.trim() && (
          <p>Issued {wallClockLabel(issuedAt, "full")} AST</p>
        )}
        {startsLater && (
          <p>
            Valid from{" "}
            {wallClockLabel(validFrom ?? "", sameYear ? "withinYear" : "full")}{" "}
            AST
          </p>
        )}
        {validTo?.trim() && (
          <p>
            Valid until{" "}
            {wallClockLabel(validTo, sameYear ? "withinYear" : "full")} AST
          </p>
        )}
      </div>
    </div>
  );
}

/**
 * The top of an issued report: whose it is, what it is, how long it holds and
 * what it says at a glance. The same block for every kind of product.
 */
export function ReportMasthead({
  kind,
  now,
  pdfHref,
  state,
  summary,
  values,
}: {
  kind: ProductKind;
  now: Date;
  pdfHref: string;
  state: ReportState;
  summary: ReportSummary;
  values: ProductValues;
}) {
  const { facts, headline } = summary;
  // A sea state is a few words; a summary is a sentence and needs less size.
  const headlineSize =
    (headline?.length ?? 0) > 40
      ? "text-heading-sm leading-heading-sm"
      : "text-heading-lg leading-heading-lg";
  return (
    // In front of the report bar, whose first row waits behind it.
    <header className="gm-band-end text-gm-text-inverse relative z-20 flex flex-col gap-4 pt-1 pb-6 lg:pb-9">
      <div className="flex items-start justify-between gap-3">
        <div>
          <h1 className="font-gm-heading text-heading-lg leading-heading-lg sm:text-gm-display font-bold tracking-wide text-balance uppercase">
            {productTitle(kind)}
          </h1>
          <p className="text-body-sm leading-body-sm mt-1">
            Grenada Meteorological Service
          </p>
        </div>
        <p className="border-gm-text-inverse/50 text-body-sm leading-body-sm shrink-0 rounded-full border px-3 py-1 font-semibold">
          {REPORT_STATE_WORDS[state]}
        </p>
      </div>
      <Validity now={now} values={values} />
      {headline && (
        <p
          className={`text-gm-accent max-w-prose font-bold text-pretty whitespace-pre-wrap ${headlineSize}`}
        >
          {headline}
        </p>
      )}
      {facts.length > 0 && (
        <dl className="grid grid-cols-2 gap-x-3 gap-y-3 lg:grid-cols-4">
          {facts.map(({ icon, label, value }) => {
            const Icon = ICONS[icon];
            return (
              <div
                className="grid grid-cols-[1.5rem_minmax(0,1fr)] content-start gap-x-3"
                key={label}
              >
                <Icon
                  aria-hidden="true"
                  className="text-gm-sky row-span-2 mt-0.5 size-6"
                  style={icon === "swell" ? swellArrow(value) : undefined}
                />
                <dd className="text-body leading-body font-bold tabular-nums">
                  {value}
                </dd>
                <dt className="text-body-sm leading-body-sm col-start-2 row-start-2">
                  {label}
                </dt>
              </div>
            );
          })}
        </dl>
      )}
      {/* Plain anchor: a route handler, not a page (typed routes). */}
      <a
        className="bg-gm-text-inverse text-gm-navy text-body leading-body focus-visible:ring-gm-accent flex min-h-11 w-fit items-center gap-2 rounded-full px-5 font-bold outline-none focus-visible:ring-2 print:hidden"
        href={pdfHref}
      >
        <DownloadIcon aria-hidden="true" className="size-4" />
        Download PDF
      </a>
    </header>
  );
}
