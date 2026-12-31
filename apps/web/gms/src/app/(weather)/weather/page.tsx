import { HomeSections } from "@/components/home/home-sections";
import { WeatherSurface } from "@/components/home/weather-surface";
import { defaultLocation } from "@/lib/locations";

export const metadata = {
  title: "Today's forecast",
  description:
    "Today's official forecast for Grenada, Carriacou and Petite Martinique: sky, temperature, rain, wind and seas.",
};

/** Today: the home page, opened on today's forecast tab. */
export default function TodayPage() {
  return (
    <>
      <WeatherSurface location={defaultLocation()} selected="today" />
      <HomeSections />
    </>
  );
}
