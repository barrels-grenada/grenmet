import { NextResponse } from "next/server";
import { fetchActiveAlerts } from "@/lib/cap";
import { warningVersion } from "@/lib/cap-alerts";
import { nextRead } from "@/lib/next-read";
import { isCloudflareWorker } from "@/lib/runtime";

async function readVersion(): Promise<string | null> {
  const alerts = await fetchActiveAlerts();
  return alerts.status === "ok" ? warningVersion(alerts) : null;
}

// Every open page asks this, so under load one read answers all who wait for it.
const sharedVersion = nextRead(readVersion, (version) => version === null);

/**
 * Which warnings are in effect, as one short text. Every open page asks this a few
 * times a minute; the API answers from its copy of a few seconds.
 *
 * 503 while the warnings cannot be read. An open page then reads itself again and says
 * that they cannot be retrieved, as a page that is opened now does.
 */
export async function GET() {
  const headers = { "Cache-Control": "no-store" };
  const version = await (isCloudflareWorker()
    ? readVersion()
    : sharedVersion());
  return NextResponse.json(
    { version },
    { headers, status: version === null ? 503 : 200 }
  );
}
