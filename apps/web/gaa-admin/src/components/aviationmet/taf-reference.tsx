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
const READ: object = {
  // Not a copy that the browser kept: its server time would be up to a minute old.
  headers: { ...BACKGROUND_READ, "cache-control": "no-cache" },
};

/**
 * An answer that could not read the observations keeps the report that was read
 * before, so it stays on the page with its true age until it is no longer current.
 */
function keepReport(before: unknown, next: unknown): unknown {
  const old = before as AerodromeWeatherPublic | undefined;
  const answer = next as AerodromeWeatherPublic;
  if (answer.metar_readable !== false || !old) return answer;
  return { ...answer, last_metar_at: old.last_metar_at, metar: old.metar };
}

/** How old a report is, in words. It is never shown without this. */
export function reportAge(observedAt: string, now: Date): string {
  const minutes = Math.floor(
    (now.getTime() - Date.parse(observedAt)) / MINUTE_MS
  );
  if (minutes < 1) return "less than a minute ago";
  if (minutes < 60) return `${minutes} min ago`;
  return `${Math.floor(minutes / 60)} h ${minutes % 60} min ago`;
}

/**
 * The time by the server: its own time in the answer, and what has passed here since.
 * A desk clock that is wrong then gives no wrong age. Null when the answer has none.
 */
function serverTime(
  data: AerodromeWeatherPublic | undefined,
  readAt: number,
  now: Date
): Date | null {
  if (!data?.as_of) return null;
  const since = Math.max(0, now.getTime() - readAt);
  return new Date(Date.parse(data.as_of) + since);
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

/** No age at all rather than a wrong one. */
function Age({ now, observedAt }: { now: Date | null; observedAt: string }) {
  return now ? (
    <>
      , <strong>{reportAge(observedAt, now)}</strong>
    </>
  ) : null;
}

/**
 * No report to write from: said aloud, with since when, so that a METAR that did not
 * come is noticed. The age stands outside the alert, or it would be read each minute.
 */
function MissingReport({
  last,
  now,
  unread,
}: {
  last: string | null;
  now: Date | null;
  /** The read failed, so a report may exist. */
  unread: boolean;
}) {
  return (
    <div className="border-destructive space-y-1 rounded-md border-2 p-3 text-sm">
      <p className="font-semibold" role="alert">
        {unread
          ? "The latest report could not be read just now."
          : "No current report: no METAR or SPECI of the last 90 minutes is here."}
      </p>
      {last ? (
        <p>
          The last one {unread ? "read " : ""}was observed {formatDesk(last)}
          <Age now={now} observedAt={last} />.
        </p>
      ) : null}
      {last || unread ? null : (
        <p>When the last one was observed is not known.</p>
      )}
    </div>
  );
}

function LatestReport({ now }: { now: Date }) {
  const read = useAviationmetPublicAerodromeWeather({
    client: READ,
    query: {
      refetchInterval: MINUTE_MS,
      refetchOnWindowFocus: "always",
      retry: false,
      structuralSharing: keepReport,
    },
  });
  // Without a network the read waits and gives no error. After a failed first read
  // each new try counts as pending again: keep the warning instead of blinking.
  const failed =
    read.data?.metar_readable === false ||
    read.isError ||
    read.fetchStatus === "paused" ||
    (read.isPending && read.errorUpdateCount > 0);
  if (read.isPending && !failed) {
    return <p role="status">Reading the latest report…</p>;
  }
  const known = serverTime(read.data, read.dataUpdatedAt, now);
  const report = currentReport(read.data, known ?? now);
  if (report) {
    return (
      <>
        <Coded>{report.text}</Coded>
        <p className="text-sm">
          Observed {formatDesk(report.reported_at)}
          <Age now={known} observedAt={report.reported_at} />.
        </p>
        {failed ? (
          <p className="text-sm" role="alert">
            We could not look for a newer report just now.
          </p>
        ) : null}
      </>
    );
  }
  return (
    <MissingReport
      last={read.data?.metar?.reported_at ?? read.data?.last_metar_at ?? null}
      now={known}
      unread={failed}
    />
  );
}

/**
 * What a forecaster looks at while writing: the newest report with its age, and the
 * TAF in force. To read only: nothing from here goes into the form.
 */
export function TafReference({
  aerodrome,
  asOf,
  inForce,
  now,
}: {
  aerodrome: string;
  /** When the TAFs were last read, if they could not be read again since. */
  asOf: string | null;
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
              : `${asOf ? "When last read: no" : "No"} TAF in force for ${place || "this aerodrome"}.`}
          </p>
        )}
        {asOf && inForce !== null ? (
          <p className="text-sm font-semibold" role="alert">
            Read at {formatDesk(asOf)} and not again since: a newer TAF may
            exist.
          </p>
        ) : null}
      </div>
      <p className="text-muted-foreground text-xs lg:col-span-2">
        To read beside the form. Nothing from here is filled in.
      </p>
    </section>
  );
}
