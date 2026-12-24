import { HomeSections } from "@/components/home/home-sections";
import { WeatherSurface } from "@/components/home/weather-surface";
import { defaultLocation } from "@/lib/locations";

export const metadata = {
  title: "Current conditions",
  description:
    "The latest surface observation from Maurice Bishop International Airport.",
};

/** The home page, opened on its Now tab (owner, 23 Dec 2026). */
export default function ConditionsPage() {
  return (
    <>
      <WeatherSurface location={defaultLocation()} />
      <HomeSections />
    </>
  );
}
