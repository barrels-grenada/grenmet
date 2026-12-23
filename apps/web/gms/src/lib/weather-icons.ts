import type { LucideIcon } from "lucide-react";
import { Cloud, CloudRain, CloudSun, Sun } from "lucide-react";

export type WeatherCondition = "cloudy" | "partly-cloudy" | "showers" | "sunny";

/** A forecast's sky; "clear" and "fair" are a night, which is never sunny. */
export type ForecastCondition = WeatherCondition | "clear" | "fair";

export const WEATHER_CONDITION_LABEL: Record<ForecastCondition, string> = {
  clear: "Clear",
  cloudy: "Cloudy",
  fair: "Fair",
  "partly-cloudy": "Sunny intervals",
  showers: "Showers",
  sunny: "Sunny",
};

const WEATHER_ICON: Record<WeatherCondition, LucideIcon> = {
  cloudy: Cloud,
  "partly-cloudy": CloudSun,
  showers: CloudRain,
  sunny: Sun,
};

export function weatherIcon(condition: WeatherCondition): LucideIcon {
  return WEATHER_ICON[condition];
}
