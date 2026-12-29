"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { FreshnessNotice } from "@/components/freshness-notice";
import { usePassed } from "@/components/in-force";
import type { AlertsSource } from "@/components/with-alerts";
import { WithReadAlerts } from "@/components/with-alerts";
import type { AlertsResult } from "@/lib/cap-alerts";
import { nextWarningChange, warningVersion } from "@/lib/cap-alerts";
import { postedLabel } from "@/lib/clock";
import { reportError } from "@/lib/report-error";
import { MAX_REPORTED_KINDS, readErrorKind } from "@/lib/report-read-error";
import { setStoppedClock } from "@/lib/stopped-clock";

/** How often an open page asks whether the warnings changed, at most. */
export const CHECK_EVERY_MS = 15_000;
/** A page that shows warnings (`ReadOften`) reads itself again within half a minute. */
export const READ_OFTEN_MS = 28_000;
/** Any other page, for its forecasts and readings. Its masthead follows each check. */
export const READ_EVERY_MS = 120_000;
/** Without an answer for this long, the page says that it has stopped updating. */
export const SILENT_AFTER_MS = 30_000;
const CHECK_TIMEOUT_MS = 8000;
/** The site answers, but this release of it knows no version. */
const NO_VERSION = "none";

/** Spreads the pages that a storm brings in at the same moment. Never later than `ms`. */
const spread = (ms: number) => ms * (1 - Math.random() * 0.2);

let showingWarnings = 0;

/**
 * Put this on a page or a part that shows more of a warning than the masthead: one
 * warning, its other areas, past ones. The version tells only what the masthead shows,
 * so such a page reads itself again often, whatever the version says.
 */
export function ReadOften() {
  useEffect(() => {
    showingWarnings += 1;
    return () => {
      showingWarnings -= 1;
    };
  }, []);
  return null;
}

/** `AbortSignal.timeout`, also for Safari before 16, which doesn't have it. */
function abortedAfter(ms: number): AbortSignal {
  if ("timeout" in AbortSignal) return AbortSignal.timeout(ms);
  const stop = new AbortController();
  setTimeout(() => stop.abort(), ms);
  return stop.signal;
}

/**
 * The present version of the warnings, "unavailable" when the site answers that it
 * can't read them, null without an answer from the site. After a return to a release
 * without versions the address is gone; then the page itself must answer.
 */
async function presentVersion(): Promise<string | null> {
  try {
    const options: RequestInit = {
      cache: "no-store",
      // Staging lets a visitor in by a cookie. The route itself reads none.
      credentials: "same-origin",
      signal: abortedAfter(CHECK_TIMEOUT_MS),
    };
    const response = await fetch("/api/alerts/version", options);
    if (response.status === 404) {
      const page = await fetch(window.location.href, {
        ...options,
        method: "HEAD",
      });
      return page.ok ? NO_VERSION : null;
    }
    if (!(response.ok || response.status === 503)) return null;
    const { version } = (await response.json()) as { version?: unknown };
    if (version === null) return "unavailable";
    return typeof version === "string" ? version : null;
  } catch {
    // Expected while the site or the reader's connection is down: the notice says so.
    return null;
  }
}

/**
 * The site's clock, from the time that a page was written. `possibly` never goes back when
 * the device's clock is set, and counts on while a phone sleeps, when `performance` can
 * stand still; it runs ahead when that clock is set forward. `surely` is `performance` alone.
 */
function clockFrom(readAt: number) {
  const start = performance.now();
  let time = readAt;
  let wall = Date.now();
  let steady = start;
  return {
    possibly: () => {
      const nowWall = Date.now();
      const nowSteady = performance.now();
      time += Math.max(nowWall - wall, nowSteady - steady);
      wall = nowWall;
      steady = nowSteady;
      return time;
    },
    surely: () => readAt + performance.now() - start,
  };
}

/**
 * The most time that the first page can have been on its way: since the browser asked for
 * it, when it says. By then the page is that much older than `readAt` lets it seem.
 */
function firstPageTook(): number {
  const now = performance.now();
  const [page] = performance.getEntriesByType("navigation");
  return page ? now - (page as PerformanceNavigationTiming).requestStart : 0;
}

/** What the page says after silence. Both times are by the site's clock. */
function Silence({
  alerts,
  lastAnswer,
  now,
}: {
  alerts: AlertsResult;
  lastAnswer: number;
  now: number;
}) {
  const change = nextWarningChange(alerts);
  const over = usePassed(change === undefined ? [] : [change]) > 0;
  let message =
    // Opened during an outage: there is no last update to name.
    "This page still can't read the warnings, and keeps trying. There may be one in effect, so listen to local radio or call NaDMA.";
  if (alerts.status === "ok") {
    // The time ends in "a.m." or "p.m.", so it closes the sentence itself.
    const last = postedLabel(new Date(lastAnswer).toISOString(), new Date(now));
    message = `This page has stopped updating. Last update: ${last}${over ? " A start or end time shown here has passed since then." : ""} Warnings may have changed, so listen to local radio or call NaDMA.`;
  }
  return (
    // Above the warnings and in view while the reader scrolls. The masthead makes way for
    // it (`header.tsx`), so a phone keeps room for the page.
    <div
      className="bg-background border-gm-border sticky top-0 z-50 border-b pb-2"
      id="stopped-updating"
    >
      <div className="ui-column">
        <FreshnessNotice message={message} />
      </div>
    </div>
  );
}

function Watch({ alerts, readAt }: { alerts: AlertsResult; readAt: number }) {
  const router = useRouter();
  const [silence, setSilence] = useState<{
    lastAnswer: number;
    now: number;
    /** The page that fell silent: a newly read one ends the notice, no answer does. */
    page: number;
  } | null>(null);
  /**
   * When the site last confirmed what the page shows, when the page was read, since when
   * a new reading is under way (0 for none), whether a check failed since, and whether
   * the reader came back to the page and it wasn't read since.
   */
  const times = useRef({
    answer: readAt,
    asked: 0,
    back: false,
    failed: false,
    read: readAt,
  });
  const clock = useRef({ possibly: () => readAt, surely: () => readAt });
  const siteTime = () => clock.current.possibly();
  /** The most time that this page was on its way. Unknown until the first is there. */
  const took = useRef<number | undefined>(undefined);

  useEffect(() => {
    const { asked } = times.current;
    if (took.current === undefined) took.current = firstPageTook();
    else took.current = asked && clock.current.possibly() - asked;
    clock.current = clockFrom(readAt);
    times.current.answer = readAt;
    // By the new clock, too: the server's own can have gone back since the last reading.
    times.current.read = readAt;
    times.current.asked = 0;
    times.current.failed = false;
    // Read again, so the page no longer has to judge by itself what is over.
    setStoppedClock(null);
    return () => setStoppedClock(null);
  }, [readAt]);

  const silent = silence?.page === readAt;
  // The times of the checks count from the arrival of the page, or a slow server would get
  // more of them. What may have ended is judged with the time on the way, too.
  const tick = useEffectEvent(() =>
    setStoppedClock(clock.current.surely(), siteTime() + (took.current ?? 0))
  );
  useEffect(() => {
    if (!silent) return;
    tick();
    const timer = window.setInterval(tick, 1000);
    return () => window.clearInterval(timer);
  }, [silent]);

  /**
   * How long until the page must say that it has stopped updating. A reading under way
   * gets as long as a check: back on a page that was hidden, the last answer is old.
   */
  const untilSilent = () => {
    const { answer, asked } = times.current;
    return (
      Math.max(answer + SILENT_AFTER_MS, asked && asked + CHECK_TIMEOUT_MS) -
      siteTime()
    );
  };
  const sayIfSilent = () => {
    if (untilSilent() <= 0)
      setSilence({
        lastAnswer: times.current.answer,
        now: siteTime(),
        page: readAt,
      });
  };

  /** The next check, or the moment to say so when that comes first. */
  const untilNext = (took: number) => {
    const { asked, failed } = times.current;
    const silentIn = untilSilent();
    const wait = Math.max(0, spread(CHECK_EVERY_MS) - took);
    return (asked || failed) && silentIn > 0 ? Math.min(silentIn, wait) : wait;
  };

  /** Asks, reads the page again when it must, and says how long to wait. */
  const check = useEffectEvent(async (): Promise<number> => {
    const seen = times.current;
    const unsure = seen.failed || seen.asked > 0;
    if (unsure) sayIfSilent();
    // A check that hangs must not hold the notice back.
    const speak = unsure
      ? window.setTimeout(sayIfSilent, Math.max(0, untilSilent()))
      : undefined;
    const asked = siteTime();
    const version = await presentVersion();
    window.clearTimeout(speak);
    const now = siteTime();
    // All waits count from the question: slow answers must not add up.
    const took = now - asked;
    if (version === null) {
      // Never refresh now: Next.js would swap the page for the browser's error page.
      seen.failed = true;
      sayIfSilent();
      return untilNext(took);
    }
    seen.failed = false;
    const wasSilent = now - seen.answer >= SILENT_AFTER_MS;
    const known = version !== NO_VERSION;
    const changed = known && version !== warningVersion(alerts);
    // The check is light and can answer while the page itself hangs. So it confirms
    // only a page that shows the same warnings and isn't being read again.
    if (known && !(changed || wasSilent || seen.asked)) seen.answer = now;
    // Decided at the answer, and early when the next one would come too late.
    const readEvery =
      showingWarnings > 0 || !known ? READ_OFTEN_MS : READ_EVERY_MS;
    const due = seen.back || now + took >= seen.read + readEvery;
    seen.back = false;
    if (due || wasSilent || changed) {
      seen.read = now;
      seen.asked ||= now;
      router.refresh();
    }
    return Math.min(
      untilNext(took),
      Math.max(0, seen.read + readEvery - took - now)
    );
  });

  /** A check that broke confirms nothing either, so the page must say so in time. */
  const checkBroke = useEffectEvent(() => {
    times.current.failed = true;
    sayIfSilent();
  });

  useEffect(() => {
    let timer: number | undefined;
    let running = false;
    let stopped = false;
    const reported = new Set<string>();
    const next = (wait: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(run, wait);
    };
    async function run() {
      if (running) return;
      running = true;
      let wait = spread(CHECK_EVERY_MS);
      try {
        if (document.visibilityState === "visible") wait = await check();
      } catch (error) {
        checkBroke();
        const kind = readErrorKind(error);
        if (reported.size < MAX_REPORTED_KINDS && !reported.has(kind)) {
          reported.add(kind);
          reportError(error, "gms-keep-current");
        }
      } finally {
        // Whatever went wrong: a page that stops asking would keep its warnings for good.
        running = false;
        next(wait);
      }
    }
    // Back on the page, also after a short absence: ask at once, then read it again.
    const onVisibility = () => {
      times.current.back ||= document.visibilityState === "visible";
      run();
    };
    document.addEventListener("visibilitychange", onVisibility);
    next(spread(CHECK_EVERY_MS));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", onVisibility);
    };
  }, []);

  return silence && silent ? (
    <Silence
      alerts={alerts}
      lastAnswer={silence.lastAnswer}
      now={silence.now}
    />
  ) : null;
}

/**
 * Keeps an open page true. It asks a few times a minute whether the warnings changed and
 * then reads itself again; a page that shows warnings does so every half minute in any
 * case, any other every two minutes. Without an answer, or while a reading of the page
 * hangs, it says so until a newly read page has arrived, and doesn't show old
 * warnings as if they were current (`in-force.tsx`). Back on the page, it reads itself again
 * at once.
 */
export function KeepCurrent({
  alerts,
  readAt,
}: {
  alerts: AlertsSource;
  /** When the site wrote this page, by its own clock (epoch ms). */
  readAt: number;
}) {
  return (
    <WithReadAlerts alerts={alerts} fallback={null}>
      {(value) => <Watch alerts={value} readAt={readAt} />}
    </WithReadAlerts>
  );
}
