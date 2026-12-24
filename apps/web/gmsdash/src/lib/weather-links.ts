import { appById } from "@barrelsgd/ui/lib/app-catalogue";
import { env } from "@/lib/env";

// Staging links to the staging site; without the setting, to the public one.
const weather = env.NEXT_PUBLIC_GMS_APP_URL || appById("weather")?.url;
export const ALERTS_URL = new URL("/alerts", weather).href;
export const FORECAST_URL = new URL("/weather", weather).href;
