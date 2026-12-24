import { NextResponse } from "next/server";
import { fetchActiveAlerts } from "@/lib/cap";
import { warningVersion } from "@/lib/cap-alerts";

/**
 * Which warnings are in effect, as one short text. Every open page asks this a few
 * times a minute instead of building itself again; the answer comes from the read
 * that visitors share, so it costs the API nothing extra.
 */
export async function GET() {
  return NextResponse.json(
    { version: warningVersion(await fetchActiveAlerts()) },
    { headers: { "Cache-Control": "no-store" } }
  );
}
