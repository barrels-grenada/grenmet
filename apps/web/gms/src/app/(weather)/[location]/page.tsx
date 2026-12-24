import { notFound } from "next/navigation";
import { HomeSections } from "@/components/home/home-sections";
import { WeatherSurface } from "@/components/home/weather-surface";
import { locationBySlug, prefixedLocationParams } from "@/lib/locations";

/**
 * Home for a non-default place, e.g. `/carriacou`: the hero for that place over
 * the same sections as `/`, so choosing a place works like a tab (owner, 23 Dec
 * 2026). Only enabled places are
 * generated; any other slug is a 404 (and real routes always win).
 */
export const dynamicParams = false;

export function generateStaticParams() {
  return prefixedLocationParams();
}

type Params = Promise<{ location: string }>;

export async function generateMetadata({ params }: { params: Params }) {
  const place = locationBySlug((await params).location);
  return place
    ? {
        title: `${place.name} weather`,
        description: `The official forecast, current conditions and warnings for ${place.name}, from the Grenada Meteorological Service.`,
      }
    : { title: "Weather" };
}

export default async function LocationHomePage({ params }: { params: Params }) {
  const place = locationBySlug((await params).location);
  if (!place || place.isDefault) {
    notFound();
  }
  return (
    <>
      <WeatherSurface location={place} />
      <HomeSections />
    </>
  );
}
