import { isCurrentProduct, isProductKind } from "@barrelsgd/gms/products";
import { dayRange, fetchPublicTides, grenadaDay } from "@/lib/almanac";
import { clock12 } from "@/lib/clock";
import { localTime } from "@/lib/current-conditions";
import { isStale } from "@/lib/freshness";
import { fetchPublishedProducts } from "@/lib/products";
import { tidesAhead } from "@/lib/tide-curve";
import { getWeatherSnapshot } from "@/lib/weather-snapshot";

/** What the phone menu says is happening now; null where nothing is known. */
export interface MenuNow {
  sea: string | null;
  weather: { sky: string | null; temperature: number } | null;
}

/** Never an old reading or a forecast no longer in force: then null. */
export async function readMenuNow(now: Date): Promise<MenuNow> {
  const today = grenadaDay(now);
  const [snapshot, marine, tides] = await Promise.all([
    getWeatherSnapshot(),
    fetchPublishedProducts("marine-forecast"),
    fetchPublicTides(today, dayRange(today, 2).at(-1) ?? today),
  ]);
  const { current } = snapshot;
  const product = marine.products.find(
    (item) =>
      isProductKind(item.kind) &&
      isCurrentProduct({ ...item, kind: item.kind }, now.getTime())
  );
  const [tide] =
    tides.status === "ok" ? tidesAhead(tides.tides.events, now) : [];
  const parts = [
    product?.values.seaStateFrom ?? product?.values.seaState,
    tide &&
      `${tide.event_type === "HIGH" ? "High" : "Low"} tide ${clock12(localTime(tide.time_local))} (predicted)`,
  ].filter(Boolean);
  return {
    sea: parts.length > 0 ? parts.join(" · ") : null,
    weather:
      current?.temperature == null || isStale(current.observedAt, now)
        ? null
        : { sky: current.weather ?? null, temperature: current.temperature },
  };
}
