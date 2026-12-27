import { NextResponse } from "next/server";
import { fetchActiveAlerts } from "@/lib/cap";
import { warningVersion } from "@/lib/cap-alerts";

/**
 * Which warnings are in effect, as one short text. Every open page asks this a few
 * times a minute; the API answers from its copy of a few seconds.
 *
 * 503 while the warnings cannot be read. An open page then reads itself again and says
 * that they cannot be retrieved, as a page that is opened now does.
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const alerts = await fetchActiveAlerts();
  return alerts.status === "ok"
    ? NextResponse.json({ version: warningVersion(alerts) }, { headers })
    : NextResponse.json({ version: null }, { headers, status: 503 });
}
