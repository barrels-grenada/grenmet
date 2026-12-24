import { appById } from "@barrelsgd/ui/lib/app-catalogue";

const weather = appById("weather")?.url;
export const ALERTS_URL = new URL("/alerts", weather).href;
export const FORECAST_URL = new URL("/weather", weather).href;
