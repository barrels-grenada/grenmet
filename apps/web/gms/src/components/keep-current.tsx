"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useRef, useState } from "react";
import { FreshnessNotice } from "@/components/freshness-notice";
import type { AlertsSource } from "@/components/with-alerts";
import { WithAlerts } from "@/components/with-alerts";
import type { AlertsResult } from "@/lib/cap-alerts";
import { nextWarningChange, warningVersion } from "@/lib/cap-alerts";
import { postedLabel } from "@/lib/clock";

/** How often an open page asks whether the warnings changed, at most. */
export const CHECK_EVERY_MS = 15_000;
/** A page that shows warnings (`ReadOften`) reads itself again within half a minute. */
export const READ_OFTEN_MS = 28_000;
/** Any other page, for its forecasts and readings. Its masthead follows each check. */
export const READ_EVERY_MS = 120_000;
/** Without an answer for this long, the page says that it has stopped updating. */
export const SILENT_AFTER_MS = 30_000;
const CHECK_TIMEOUT_MS = 8000;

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
 * can't read them, null without an answer from the site.
 */
async function presentVersion(): Promise<string | null> {
  try {
    const response = await fetch("/api/alerts/version", {
      cache: "no-store",
      // Staging lets a visitor in by a cookie. The route itself reads none.
      credentials: "same-origin",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!(response.ok || response.status === 503)) return null;
    const { version } = (await response.json()) as { version?: unknown };
    if (version === null) return "unavailable";
    return typeof version === "string" ? version : null;
  } catch {
    // Expected while the site or the reader's connection is down: the notice says so.
    return null;
  }
}

function silenceNotice(lastAnswer: number, alerts: AlertsResult): string {
  // Opened during an outage: there is no last update to name.
  if (alerts.status !== "ok")
    return "This page still can't read the warnings, and keeps trying. There may be one in effect, so listen to local radio or call NaDMA.";
  const change = nextWarningChange(alerts);
  const over =
    change !== undefined && change <= Date.now()
      ? " A warning shown here has started or ended since then."
      : "";
  return `This page has stopped updating. Last update: ${postedLabel(new Date(lastAnswer).toISOString())}.${over} Warnings may have changed, so listen to local radio or call NaDMA.`;
}

function Watch({ alerts }: { alerts: AlertsResult }) {
  const router = useRouter();
  const [notice, setNotice] = useState<string | null>(null);
  const [startedAt] = useState(() => Date.now());
  /** When the last answer came, when the page was read, and whether a check failed since. */
  const times = useRef({ answer: startedAt, failed: false, read: startedAt });

  const sayIfSilent = () => {
    const { answer } = times.current;
    if (Date.now() - answer >= SILENT_AFTER_MS)
      setNotice(silenceNotice(answer, alerts));
  };

  /** Asks, reads the page again when it must, and says how long to wait. */
  const check = useEffectEvent(async (): Promise<number> => {
    const seen = times.current;
    if (seen.failed) sayIfSilent();
    const readEvery = showingWarnings > 0 ? READ_OFTEN_MS : READ_EVERY_MS;
    const due = Date.now() >= seen.read + readEvery;
    const version = await presentVersion();
    const now = Date.now();
    if (version === null) {
      // Never refresh now: Next.js would swap the page for the browser's error page.
      seen.failed = true;
      sayIfSilent();
      const silentIn = seen.answer + SILENT_AFTER_MS - now;
      return silentIn > 0
        ? Math.min(silentIn, spread(CHECK_EVERY_MS))
        : spread(CHECK_EVERY_MS);
    }
    const wasSilent = now - seen.answer >= SILENT_AFTER_MS;
    seen.answer = now;
    seen.failed = false;
    setNotice(null);
    if (due || wasSilent || version !== warningVersion(alerts)) {
      seen.read = now;
      router.refresh();
    }
    return Math.min(
      spread(CHECK_EVERY_MS),
      Math.max(0, seen.read + readEvery - now)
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
    // Back on the page, for example after the phone was locked: ask at once.
    document.addEventListener("visibilitychange", run);
    next(spread(CHECK_EVERY_MS));
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, []);

  return notice ? (
    <div className="ui-column pb-2">
      <FreshnessNotice message={notice} />
    </div>
  ) : null;
}

/**
 * Keeps an open page true. It asks a few times a minute whether the warnings changed and
 * then reads itself again; a page that shows warnings does so every half minute in any
 * case, any other every two minutes. Without an answer it says so, and doesn't show old
 * warnings as if they were current.
 */
export function KeepCurrent({ alerts }: { alerts: AlertsSource }) {
  return (
    <WithAlerts alerts={alerts} fallback={null}>
      {(value) => <Watch alerts={value} />}
    </WithAlerts>
  );
}
