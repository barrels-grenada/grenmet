import { cache } from "react";
import { fetchPublicTides } from "@/lib/almanac";
import { currentConditions } from "@/lib/current-conditions";
import {
  unavailableWeather,
  weatherFromForecast,
} from "@/lib/forecast-selection";
import { fetchCurrentConditions, fetchPublicForecast } from "@/lib/products";

/** Issued forecasts plus the latest MBIA register reading, fetched together. */
export const getWeatherSnapshot = cache(async () => {
  const [forecast, current] = await Promise.all([
    fetchPublicForecast(),
    fetchCurrentConditions(),
  ]);
  const weather = forecast
    ? weatherFromForecast(forecast)
    : unavailableWeather();
  const observation = current?.observation;
  const lastDay = weather.days.at(-1)?.date ?? weather.baseDate;
  const tides = await fetchPublicTides(weather.baseDate, lastDay);
  const turns = tides.status === "ok" ? tides.tides.events : [];
  return {
    ...weather,
    days: weather.days.map((day) => ({
      ...day,
      tides: turns.filter((turn) => turn.time_local.startsWith(day.date)),
    })),
    todayIssuedAt: forecast?.periods[0]?.source?.issued_at,
    current: observation ? currentConditions(observation) : null,
  };
});
