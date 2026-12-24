"use client";

import type {
  AerodromeReportPublic,
  AerodromeWeatherPublic,
  TafPublic,
} from "@barrelsgd/api-client";
import { useAviationmetPublicAerodromeWeather } from "@barrelsgd/api-client";
import { formatDesk, HOME_AERODROME } from "@/lib/aviationmet/warnings";
import { BACKGROUND_READ } from "@/lib/background-request";

const MINUTE_MS = 60_000;
/**
 * The page makes these reads by itself, so they do not keep a session alive. The
 * generated type leaves headers out, because the route itself names none.
 */
const READ: object = { headers: BACKGROUND_READ };

/** How old a report is, in words. It is never shown without this. */
export function reportAge(observedAt: string, now: Date): string {
  const minutes = Math.floor(
    (now.getTime() - Date.parse(observedAt)) / MINUTE_MS
  );
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
}

/** The report while it counts as current; the API says until when. */
function currentReport(
  data: AerodromeWeatherPublic | undefined,
  now: Date
): AerodromeReportPublic | null {
  const metar = data?.metar;
  return metar && Date.parse(metar.valid_until) > now.getTime() ? metar : null;
}

function Coded({ children }: { children: string }) {
  return (
    <pre className="bg-muted overflow-x-auto rounded-md p-3 font-mono text-sm whitespace-pre-wrap">
      {children}
    </pre>
  );
}

function LatestReport({ now }: { now: Date }) {
  const read = useAviationmetPublicAerodromeWeather({
    client: READ,
    query: {
      refetchInterval: MINUTE_MS,
      refetchOnWindowFocus: "always",
      retry: false,
    },
  });
  if (read.isPending) return <p role="status">Reading the latest report…</p>;
  const report = currentReport(read.data, now);
  return (
    <>
      {report ? (
        <>
          <Coded>{report.text}</Coded>
          <p className="text-sm">
            Observed {formatDesk(report.reported_at)},{" "}
            <strong>{reportAge(report.reported_at, now)}</strong>.
          </p>
        </>
      ) : null}
      {read.isError ? (
        <p className="text-sm" role="alert">
          {report
            ? "We could not look for a newer report just now."
            : "The latest report could not be read just now."}
        </p>
      ) : null}
      {report || read.isError ? null : (
        <p className="text-sm">
          No METAR or SPECI of the last 90 minutes is available.
        </p>
      )}
    </>
  );
}

/**
 * What a forecaster looks at while writing: the newest report with its age, and the
 * TAF in force. To read only: nothing from here goes into the form.
 */
export function TafReference({
  aerodrome,
  inForce,
  now,
}: {
  aerodrome: string;
  /** The TAFs in force; null when the desk cannot tell. */
  inForce: TafPublic[] | null;
  now: Date;
}) {
  const place = aerodrome.trim().toUpperCase();
  const taf = inForce?.find((one) => one.aerodrome === place);
  return (
    <section
      aria-label="Now at the aerodrome"
      className="border-border grid gap-4 rounded-md border p-3 lg:grid-cols-2"
    >
      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-medium">Latest report</h3>
        {place === HOME_AERODROME ? (
          <LatestReport now={now} />
        ) : (
          <p className="text-sm">
            Reports are shown for {HOME_AERODROME} only.
          </p>
        )}
      </div>
      <div className="min-w-0 space-y-2">
        <h3 className="text-sm font-medium">TAF in force</h3>
        {taf ? (
          <>
            <Coded>{taf.text}</Coded>
            <p className="text-sm">
              Valid {formatDesk(taf.valid_from)} to {formatDesk(taf.valid_to)}.
            </p>
          </>
        ) : (
          <p className="text-sm">
            {inForce === null
              ? "Not known right now."
              : `No TAF in force for ${place || "this aerodrome"}.`}
          </p>
        )}
      </div>
      <p className="text-muted-foreground text-xs lg:col-span-2">
        To read beside the form. Nothing from here is filled in.
      </p>
    </section>
  );
}
