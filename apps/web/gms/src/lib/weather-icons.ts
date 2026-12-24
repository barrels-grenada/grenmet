import type { LucideIcon } from "lucide-react";
import {
  Cloud,
  CloudLightning,
  CloudRain,
  CloudSun,
  CloudSunRain,
  Sun,
} from "lucide-react";

export type WeatherCondition =
  | "cloudy"
  | "partly-cloudy"
  | "passing-showers"
  | "showers"
  | "sunny"
  | "thunderstorms";

/** A forecast's sky; "clear" and "fair" are a night, which is never sunny. */
export type ForecastCondition = WeatherCondition | "clear" | "fair";

export const WEATHER_CONDITION_LABEL: Record<ForecastCondition, string> = {
  clear: "Clear",
  cloudy: "Cloudy",
  fair: "Fair",
  "partly-cloudy": "Sunny intervals",
  "passing-showers": "A few showers",
  showers: "Showers",
  sunny: "Sunny",
  thunderstorms: "Thunderstorms",
};

const WEATHER_ICON: Record<WeatherCondition, LucideIcon> = {
  cloudy: Cloud,
  "partly-cloudy": CloudSun,
  "passing-showers": CloudSunRain,
  showers: CloudRain,
  sunny: Sun,
  thunderstorms: CloudLightning,
};

export function weatherIcon(condition: WeatherCondition): LucideIcon {
  return WEATHER_ICON[condition];
}
