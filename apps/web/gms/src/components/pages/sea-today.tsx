import type { PublicPublishedProduct } from "@barrelsgd/api-client";
import {
  isCurrentProduct,
  isProductKind,
  withForecastSchedule,
} from "@barrelsgd/gms/products";
import {
  ArrowDownToLineIcon,
  ArrowRightIcon,
  ArrowUpToLineIcon,
  NavigationIcon,
  WavesIcon,
  WindIcon,
} from "lucide-react";
import Link from "next/link";
import type { ComponentType, ReactNode } from "react";
import { Measure } from "@/components/measure";
import type { TideEvent } from "@/lib/almanac";
import { clock12, relativeDay } from "@/lib/clock";
import { localTime } from "@/lib/current-conditions";
import { swellArrow } from "@/lib/swell-arrow";
import { tidesAhead } from "@/lib/tide-curve";
import { TIDE_NOTE } from "@/lib/tide-note";
import type { Quantity } from "@/lib/units";

/** A range the forecaster entered as two numbers; null when either is missing. */
function range(
  quantity: Quantity,
  low: string | undefined,
  high: string | undefined
) {
  if (!(low && high)) return null;
  const from = Number(low);
  const to = Number(high);
  if (!(Number.isFinite(from) && Number.isFinite(to))) return null;
  return { high: to, low: from, quantity };
}

const span = (from: string | undefined, to: string | undefined) =>
  from && to && from !== to ? `${from} to ${to.toLowerCase()}` : (from ?? to);

function Fact({
  children,
  Icon,
  label,
  turn,
}: {
  children: ReactNode;
  Icon: ComponentType<{
    "aria-hidden": true;
    className: string;
    style?: { rotate: string };
  }>;
  label: string;
  turn?: { rotate: string };
}) {
  return (
    <div className="grid grid-cols-[1.5rem_minmax(0,1fr)] gap-x-3">
      <Icon
        aria-hidden
        className="text-gm-sky row-span-2 mt-0.5 size-6"
        style={turn}
      />
      <dd className="text-body-base leading-body-base font-bold tabular-nums">
        {children}
      </dd>
      <dt className="text-body-sm leading-body-sm col-start-2 row-start-2">
        {label}
      </dt>
    </div>
  );
}

/**
 * The answer a fisher or sailor opens the page for: what the sea is like today,
 * from the Marine Forecast in force, with the next tide. Every figure is the
 * forecaster's or the tide table's; without a forecast in force the block says
 * so and shows no figures of an old one.
 */
export function SeaToday({
  now,
  products,
  status,
  tides,
}: {
  now: Date;
  products: readonly PublicPublishedProduct[];
  status: "ok" | "unavailable";
  tides: readonly TideEvent[];
}) {
  const product = products.find(
    (item) =>
      isProductKind(item.kind) &&
      isCurrentProduct({ ...item, kind: item.kind }, now.getTime())
  );
  const [tide] = tidesAhead(tides, now);
  if (status === "unavailable")
    return (
      <p
        className="text-gm-text-secondary text-body leading-body pt-4"
        role="status"
      >
        The Marine Forecast cannot be retrieved right now. It may still be in
        force: check with the forecast office before you go to sea.
      </p>
    );
  if (!(product && isProductKind(product.kind)))
    return (
      <p className="text-gm-text-secondary text-body leading-body pt-4">
        No Marine Forecast is in force right now. A new one comes out at 5:00
        a.m.
      </p>
    );
  const v = withForecastSchedule(product.kind, product.values);
  const waves = range("height", v.waveHeightMin, v.waveHeightMax);
  const wind = range("speed", v.windSpeedMin, v.windSpeedMax);
  const windFrom =
    v.windDirFrom && v.windDirTo && v.windDirFrom !== v.windDirTo
      ? `${v.windDirFrom} to ${v.windDirTo}`
      : (v.windDirFrom ?? v.windDirTo);
  const sea = span(v.seaStateFrom, v.seaStateTo) ?? v.seaState;
  const day = v.validTo ? relativeDay(v.validTo.slice(0, 10), now) : null;
  const until =
    v.validTo &&
    [clock12(v.validTo.slice(11, 16)), day?.toLowerCase()]
      .filter(Boolean)
      .join(" ");
  return (
    <section
      aria-label="The sea today"
      className="rounded-gm-card bg-gm-navy text-gm-text-inverse mt-3 mb-5 flex flex-col gap-3 p-4 lg:p-6"
    >
      <div>
        <p className="text-body-sm leading-body-sm">
          The sea today{until && ` · valid to ${until}`}
        </p>
        <h2 className="text-gm-accent text-heading-lg leading-heading-lg font-bold">
          {sea}
        </h2>
      </div>
      <dl className="grid grid-cols-2 gap-x-3 gap-y-2 lg:grid-cols-4">
        {waves && (
          <Fact Icon={WavesIcon} label="Waves">
            <Measure measure={waves} />
          </Fact>
        )}
        {wind && (
          <Fact Icon={WindIcon} label={windFrom ? `Wind ${windFrom}` : "Wind"}>
            <Measure measure={wind} />
          </Fact>
        )}
        {v.swellDir && (
          <Fact
            Icon={NavigationIcon}
            label="Swell from"
            turn={swellArrow(v.swellDir)}
          >
            {v.swellDir}
          </Fact>
        )}
        {tide && (
          <Fact
            Icon={
              tide.event_type === "HIGH"
                ? ArrowUpToLineIcon
                : ArrowDownToLineIcon
            }
            label={
              tide.event_type === "HIGH" ? "Next high tide" : "Next low tide"
            }
          >
            {clock12(localTime(tide.time_local))}
          </Fact>
        )}
      </dl>
      {tide && <p className="text-body-sm leading-body-sm">{TIDE_NOTE}</p>}
      {v.outlook && (
        <p className="text-body leading-body max-w-prose">{v.outlook}</p>
      )}
      <Link
        className="text-body-sm leading-body-sm flex min-h-11 w-fit items-center gap-1 font-bold hover:underline"
        href={`/weather/issued/${product.id}`}
      >
        Read the full Marine Forecast
        <ArrowRightIcon aria-hidden="true" className="size-4" />
      </Link>
    </section>
  );
}
