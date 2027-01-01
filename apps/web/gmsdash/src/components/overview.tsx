import type {
  GmsProLatestMetar,
  GmsProTaf,
  GmsProWarning,
} from "@barrelsgd/api-client";
import { CloudRain, Gauge, Plane, Thermometer, Wind } from "lucide-react";
import { CurrentConditions } from "@/components/current-conditions";
import { ModelGuidance } from "@/components/model-guidance";
import { OfficialProduct } from "@/components/official-product";
import { TAF_ISSUER } from "@/components/taf-list";
import { WarningsPanel } from "@/components/warnings-panel";
import { WeatherTile, WeatherTiles } from "@/components/weather-tiles";
import { compass, formatLocal } from "@/lib/chart";
import type { HourRow, OverviewSummary } from "@/lib/overview";

export interface OverviewRun {
  attribution: string;
  label: string;
  pointName: string;
  runTime: string;
}

export interface OverviewProps {
  /** Why there is no model run to show, or null when there is one. */
  guidanceNote: string | null;
  /** Latest accepted TGPY METAR; null when the call failed. */
  metar: GmsProLatestMetar | null;
  /** Epoch ms the page was loaded, for the age of the METAR. */
  now: number;
  run: OverviewRun | null;
  summary: OverviewSummary | null;
  /** TAF in force per aerodrome; null when the call failed. */
  tafs: readonly GmsProTaf[] | null;
  /** GMS warnings in effect; null when the call failed. */
  warnings: readonly GmsProWarning[] | null;
}

function windText(kt: number | null, deg: number | null): string {
  if (kt === null) return "No value";
  if (kt === 0) return "Calm";
  if (deg === null) return `${kt} kt`;
  return `${compass(deg)} ${kt} kt`;
}

/** No wind, with or without a gust: the column would read as calm. */
function isMissing(row: HourRow): boolean {
  return row.windKt === null;
}

/** Wind bars with the gust margin on top, one column per stored step. */
export function WindBars({ hours }: Readonly<{ hours: readonly HourRow[] }>) {
  const max = Math.max(
    1,
    ...hours.map((h) => Math.max(h.windKt ?? 0, h.gustKt ?? 0))
  );
  return (
    <figure>
      <div
        aria-hidden="true"
        className="flex h-36 items-stretch gap-1"
        data-testid="wind-bars"
      >
        {hours.map((h) => {
          const wind = h.windKt ?? 0;
          const extra = Math.max((h.gustKt ?? wind) - wind, 0);
          return (
            <div
              className="relative flex flex-1 flex-col justify-end"
              key={h.time}
            >
              {isMissing(h) ? (
                <span className="text-muted-foreground absolute inset-x-0 bottom-0 text-center text-xs">
                  –
                </span>
              ) : null}
              <div
                className="bg-chart-2/30 w-full rounded-t-sm"
                style={{ height: `${(extra / max) * 100}%` }}
              />
              <div
                className="bg-chart-1 w-full"
                style={{ height: `${(wind / max) * 100}%` }}
              />
            </div>
          );
        })}
      </div>
      <div aria-hidden="true" className="mt-1 flex gap-1">
        {hours.map((h) => (
          <span
            className="text-muted-foreground flex-1 text-center text-[10px] tabular-nums"
            key={h.time}
          >
            {h.hour}
          </span>
        ))}
      </div>
      <figcaption className="text-muted-foreground mt-2 text-xs">
        Wind, knots (solid) with gusts (light), by Grenada local hour.
        {hours.some(isMissing)
          ? " A dash marks an hour with no model wind."
          : ""}
      </figcaption>
      <table className="sr-only">
        <caption>Model wind and gusts in knots by Grenada local hour</caption>
        <thead>
          <tr>
            <th scope="col">Hour</th>
            <th scope="col">Wind (kt)</th>
            <th scope="col">Gust (kt)</th>
          </tr>
        </thead>
        <tbody>
          {hours.map((h) => (
            <tr key={h.time}>
              <th scope="row">{h.hour}</th>
              <td>{h.windKt ?? "none"}</td>
              <td>{h.gustKt ?? "none"}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </figure>
  );
}

function ModelTiles({ summary }: Readonly<{ summary: OverviewSummary }>) {
  const { start, peak, rainMm } = summary;
  return (
    <WeatherTiles>
      <WeatherTile
        icon={<Wind />}
        label="Model wind"
        status={
          start?.gustKt === null || start?.gustKt === undefined
            ? undefined
            : `Gusts ${start.gustKt} kt`
        }
        value={windText(start?.windKt ?? null, start?.directionDeg ?? null)}
      />
      <WeatherTile
        icon={<Gauge />}
        label="Model gust, next 12 h"
        status={
          peak ? `At ${peakHour(summary, peak.time)} Grenada time` : undefined
        }
        value={peak ? `${peak.kt} kt` : "No value"}
      />
      <WeatherTile
        icon={<CloudRain />}
        label="Model rain, next 12 h"
        value={rainMm === null ? "No value" : `${rainMm} mm`}
      />
      <WeatherTile
        icon={<Thermometer />}
        label="Model temperature"
        value={
          start?.temperatureC == null
            ? "No value"
            : `${Math.round(start.temperatureC)} °C`
        }
      />
    </WeatherTiles>
  );
}

function peakHour(summary: OverviewSummary, time: number): string {
  const hour = summary.hours.find((h) => h.time === time)?.hour;
  return hour ? `${hour}:00` : "that hour";
}

function TafPanel({ tafs }: Readonly<{ tafs: readonly GmsProTaf[] | null }>) {
  if (tafs === null) {
    return (
      <p className="text-destructive text-sm" role="alert">
        The TAF could not be loaded just now. Try again in a moment.
      </p>
    );
  }
  const taf = tafs.find((t) => t.aerodrome === "TGPY") ?? tafs[0];
  if (!taf) {
    return (
      <p className="text-muted-foreground text-sm" role="status">
        No TAF is in force. One that was issued ahead appears when it begins.
      </p>
    );
  }
  return (
    <OfficialProduct
      issuedAt={taf.issued_at}
      issuer={TAF_ISSUER}
      title={`${taf.message_type} ${taf.aerodrome}`}
      validUntil={taf.valid_to}
    >
      <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-xs leading-relaxed whitespace-pre-wrap">
        {taf.text}
      </pre>
    </OfficialProduct>
  );
}

/**
 * The signed-in overview. The centre is what TGPY is doing now: the latest
 * METAR (flight category, wind, visibility, ceiling) and the warnings in
 * effect. Below, the model wind meteogram in its guidance frame and the raw
 * issued TAF.
 */
export function Overview({
  guidanceNote,
  metar,
  now,
  run,
  summary,
  tafs,
  warnings,
}: Readonly<OverviewProps>) {
  const hasGuidance =
    run !== null && summary !== null && summary.hours.length > 0;
  return (
    <div className="space-y-6">
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          <CurrentConditions metar={metar} now={now} />
        </div>
        <section aria-label="Warnings" className="lg:col-span-2">
          <WarningsPanel warnings={warnings} />
        </section>
      </div>
      <div className="grid grid-cols-1 gap-6 lg:grid-cols-5">
        <div className="lg:col-span-3">
          {hasGuidance ? (
            <ModelGuidance
              attribution={run.attribution}
              source={`${run.label}, run of ${formatLocal(Date.parse(run.runTime))}`}
              title={`Meteogram, ${run.pointName}`}
            >
              <ModelTiles summary={summary} />
              <WindBars hours={summary.hours} />
            </ModelGuidance>
          ) : (
            <p className="text-muted-foreground text-sm" role="status">
              {guidanceNote ?? "No model run is available yet."}
            </p>
          )}
        </div>
        <div className="space-y-2 lg:col-span-2">
          <TafPanel tafs={tafs} />
          <p className="text-muted-foreground flex items-center gap-1.5 text-xs">
            <Plane aria-hidden="true" className="size-3.5" />
            The TAF in force, shown as GMS issued it.
          </p>
        </div>
      </div>
    </div>
  );
}
