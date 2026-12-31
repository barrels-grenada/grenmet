import "server-only";

import { wmoDeliveriesSchema } from "@barrelsgd/api-client";
import { readRegister } from "@/lib/register-read";

export const STATION_ID = "78958";
export const DAYS = 30;

/** Daily WMO delivery figures from FastAPI (`GET /eregister/wmo-deliveries`). */
export const loadWmoDeliveries = () =>
  readRegister("/eregister/wmo-deliveries", {
    parse: (body) => wmoDeliveriesSchema.parse(body),
    query: { days: String(DAYS), station_id: STATION_ID },
    what: "WMO deliveries",
  });
