import { NextResponse } from "next/server";
import { fetchActiveAlerts } from "@/lib/cap";
import { warningVersion } from "@/lib/cap-alerts";

/**
 * Which warnings are in effect, as one short text. Every open page asks this a few
 * times a minute instead of building itself again; the answer comes from the read
 * that visitors share, so it costs the API nothing extra.
 *
 * 503 while the warnings cannot be read: that is no answer about them. A page that
 * took it for one would swap the warnings it shows for "cannot be retrieved".
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const alerts = await fetchActiveAlerts();
  return alerts.status === "ok"
    ? NextResponse.json({ version: warningVersion(alerts) }, { headers })
    : NextResponse.json({ version: null }, { headers, status: 503 });
}
