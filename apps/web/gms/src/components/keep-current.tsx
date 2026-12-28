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

/**
 * The present version of the warnings, "unavailable" when the site answers that it
 * can't read them, null without an answer from the site. After a return to a release
 * without versions the address is gone; then the page itself must answer.
 */
async function presentVersion(): Promise<string | null> {
  const options: RequestInit = {
    cache: "no-store",
    // Staging lets a visitor in by a cookie. The route itself reads none.
    credentials: "same-origin",
    signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
  };
  try {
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

  useEffect(() => {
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
  const tick = useEffectEvent(() =>
    setStoppedClock(clock.current.surely(), siteTime())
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

  useEffect(() => {
    let timer: number | undefined;
    let running = false;
    let stopped = false;
    const next = (wait: number) => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(run, wait);
    };
    async function run() {
      if (running) return;
      let wait = spread(CHECK_EVERY_MS);
      if (document.visibilityState === "visible") {
        running = true;
        wait = await check();
        running = false;
      }
      next(wait);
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
