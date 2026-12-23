import type { LucideIcon } from "lucide-react";
import {
  ArrowDownIcon,
  ArrowDownToLineIcon,
  ArrowRightIcon,
  ArrowUpIcon,
  ArrowUpToLineIcon,
  CloudDrizzleIcon,
  CloudIcon,
  DropletIcon,
  DropletsIcon,
  EyeIcon,
  GaugeIcon,
  LeafIcon,
  SunMediumIcon,
  SunriseIcon,
  SunsetIcon,
  ThermometerSnowflakeIcon,
  ThermometerSunIcon,
  UmbrellaIcon,
  WavesHorizontalIcon,
  WavesIcon,
  WindArrowDownIcon,
  WindIcon,
} from "lucide-react";
import type { ReactNode } from "react";
import { Measure } from "@/components/measure";
import type { PressureTrend, Reading, ReadingIcon } from "@/lib/hero-readings";
import { cn } from "@/lib/utils";

const ICONS: Record<ReadingIcon, LucideIcon> = {
  air: LeafIcon,
  cloud: CloudIcon,
  dew: DropletIcon,
  gusts: WindArrowDownIcon,
  humidity: DropletsIcon,
  pressure: GaugeIcon,
  rain: UmbrellaIcon,
  rainfall: CloudDrizzleIcon,
  seas: WavesIcon,
  sunrise: SunriseIcon,
  sunset: SunsetIcon,
  swell: WavesHorizontalIcon,
  "temp-high": ThermometerSunIcon,
  "temp-low": ThermometerSnowflakeIcon,
  "tide-high": ArrowUpToLineIcon,
  "tide-low": ArrowDownToLineIcon,
  uv: SunMediumIcon,
  visibility: EyeIcon,
  wind: WindIcon,
};

/** Water readings take sky, the sun's take lime; the rest stay white. */
const TINT: Partial<Record<ReadingIcon, string>> = {
  dew: "text-gm-sky",
  humidity: "text-gm-sky",
  rain: "text-gm-sky",
  rainfall: "text-gm-sky",
  seas: "text-gm-sky",
  swell: "text-gm-sky",
  "temp-high": "text-gm-icon-sun",
  "temp-low": "text-gm-sky",
  "tide-high": "text-gm-sky",
  "tide-low": "text-gm-sky",
  sunrise: "text-gm-icon-sun",
  sunset: "text-gm-icon-sun",
  uv: "text-gm-icon-sun",
};

const TREND: Record<PressureTrend, LucideIcon> = {
  falling: ArrowDownIcon,
  rising: ArrowUpIcon,
  steady: ArrowRightIcon,
};

function Trend({ trend }: { trend: PressureTrend }) {
  const Arrow = TREND[trend];
  return (
    <>
      <Arrow
        aria-hidden="true"
        className="text-gm-accent ml-1 inline size-4 align-[-0.125em]"
        strokeWidth={2.6}
      />
      <span className="sr-only">, {trend}</span>
    </>
  );
}

/**
 * A reading the register does not carry yet shows a dash; screen readers
 * still hear "Not available yet" (sr-only), so the gap is announced in words.
 */
function valueText(reading: Reading): ReactNode {
  if (!reading.unavailable) {
    if (reading.rows) {
      // Several items (each tide): side by side, each its time over its height.
      return (
        <span className="flex flex-wrap gap-x-4 gap-y-1">
          {reading.rows.map((row) => (
            <span className="flex flex-col" key={row.time}>
              <span>{row.time}</span>
              {row.measure && (
                <span className="text-body-sm text-gm-text-inverse/80 leading-body-sm font-normal">
                  <Measure measure={row.measure} />
                </span>
              )}
            </span>
          ))}
        </span>
      );
    }
    if (!reading.measures) return reading.value;
    return reading.measures.map((measure, index) => (
      <span key={`${measure.quantity}-${measure.low}`}>
        {index > 0 && " · "}
        <Measure measure={measure} />
      </span>
    ));
  }
  return (
    <>
      <span aria-hidden="true">—</span>
      <span className="sr-only">{reading.value}</span>
    </>
  );
}

/**
 * The sky hero's reading grid: each item is an icon, the value (with an
 * optional small qualifier), then its label. Two columns on phones, more as
 * the panel widens. Air quality spans the row on phones, its level as the
 * value and the index on the right.
 */
export function ReadingGrid({
  className,
  readings,
}: {
  className?: string;
  readings: Reading[];
}) {
  if (readings.length === 0) return null;
  return (
    <dl
      className={cn(
        "border-gm-text-inverse/15 grid grid-cols-2 gap-x-3 gap-y-3 border-t pt-4 lg:grid-cols-4",
        className
      )}
    >
      {readings.map((reading) => {
        const Icon = ICONS[reading.icon];
        const quality = reading.tag !== undefined;
        return (
          <div
            className={cn(
              "grid min-w-0 grid-cols-[1.75rem_minmax(0,1fr)_auto] content-start items-start gap-x-2.5 lg:grid-cols-[2rem_minmax(0,1fr)_auto]",
              quality &&
                "bg-gm-scrim col-span-2 items-center rounded-lg px-3 py-2.5 sm:col-span-1 sm:bg-transparent sm:p-0"
            )}
            key={reading.label}
          >
            <Icon
              aria-hidden="true"
              className={cn(
                "row-span-3 mt-0.5 size-6 lg:size-7",
                TINT[reading.icon] ?? "text-gm-text-inverse"
              )}
              strokeWidth={1.6}
            />
            <dd
              className={cn(
                "text-body-base leading-body-base col-start-2 row-start-1 font-bold tabular-nums",
                reading.unavailable &&
                  "text-body-sm text-gm-text-inverse/85 leading-body-sm lg:text-body-base lg:leading-body-base font-normal"
              )}
            >
              {quality ? reading.tag : valueText(reading)}
              {reading.trend && <Trend trend={reading.trend} />}
            </dd>
            {reading.detail && (
              <dd className="text-caption leading-caption col-start-2 row-start-2 font-semibold">
                {reading.detail}
              </dd>
            )}
            <dt className="text-body-sm text-gm-text-inverse/85 leading-body-sm col-start-2 row-start-3">
              {reading.label}
            </dt>
            {quality && (
              <dd className="text-heading-sm leading-heading-sm col-start-3 row-span-3 row-start-1 grid justify-items-end font-bold tabular-nums">
                {reading.value.replace(" AQI", "")}
                <span className="text-caption leading-caption font-normal">
                  AQI
                </span>
              </dd>
            )}
          </div>
        );
      })}
    </dl>
  );
}
