import { HomeSections } from "@/components/home/home-sections";
import { WeatherSurface } from "@/components/home/weather-surface";
import { forecastDayTitle } from "@/lib/forecast-days";
import { defaultLocation } from "@/lib/locations";

interface Props {
  params: Promise<{ year: string; month: string; day: string }>;
}
export async function generateMetadata({ params }: Props) {
  const { year, month, day } = await params;
  const title = forecastDayTitle(`${year}-${month}-${day}`);
  return {
    title,
    description: `${title} for Grenada: sky, temperature, rain, wind and seas.`,
  };
}
/** A dated day: the hero with that day's tab and panel selected, then the home sections. */
export default async function ForecastDayPage({ params }: Props) {
  const { year, month, day } = await params;
  return (
    <>
      <WeatherSurface
        location={defaultLocation()}
        selected={`${year}-${month}-${day}`}
      />
      <HomeSections />
    </>
  );
}
