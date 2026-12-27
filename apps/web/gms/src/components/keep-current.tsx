"use client";

import { useRouter } from "next/navigation";
import { useEffect, useEffectEvent, useState } from "react";
import { FreshnessNotice } from "@/components/freshness-notice";
import type { AlertsSource } from "@/components/with-alerts";
import { WithAlerts } from "@/components/with-alerts";
import type { AlertsResult } from "@/lib/cap-alerts";
import { nextWarningChange, warningVersion } from "@/lib/cap-alerts";
import { postedLabel } from "@/lib/clock";

/** How often an open page asks whether the warnings changed. */
export const CHECK_EVERY_MS = 15_000;
/** How often it reads everything again: forecasts, readings, schedule boundaries. */
export const REFRESH_EVERY_MS = 120_000;
/** Without an answer for this long, the page says that it has stopped updating. */
export const SILENT_AFTER_MS = 45_000;
const CHECK_TIMEOUT_MS = 8000;

/** Spreads the pages that a storm brings in at the same moment. */
const spread = (ms: number) => ms * (1 + Math.random() * 0.2);

async function presentVersion(): Promise<string | null> {
  try {
    const response = await fetch("/api/alerts/version", {
      cache: "no-store",
      // Staging lets a visitor in by a cookie. The route itself reads none.
      credentials: "same-origin",
      signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
    });
    if (!response.ok) return null;
    const { version } = (await response.json()) as { version?: unknown };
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

  const check = useEffectEvent(
    async (seen: { answer: number; refresh: number }) => {
      const version = await presentVersion();
      const now = Date.now();
      if (version === null) {
        // Never refresh now: Next.js would swap the page for the browser's error page.
        if (now - seen.answer >= SILENT_AFTER_MS)
          setNotice(silenceNotice(seen.answer, alerts));
        return;
      }
      const wasSilent = now - seen.answer >= SILENT_AFTER_MS;
      const changed = version !== warningVersion(alerts);
      seen.answer = now;
      setNotice(null);
      if (wasSilent || changed || now >= seen.refresh) {
        // After a change once more at the next check: other answers on the page, such as
        // the list of past warnings, have copies that can be some seconds behind.
        seen.refresh = changed ? now : now + spread(REFRESH_EVERY_MS);
        router.refresh();
      }
    }
  );

  useEffect(() => {
    const seen = {
      answer: startedAt,
      refresh: startedAt + spread(REFRESH_EVERY_MS),
    };
    let timer: number | undefined;
    let running = false;
    let stopped = false;
    const next = () => {
      window.clearTimeout(timer);
      if (!stopped) timer = window.setTimeout(run, spread(CHECK_EVERY_MS));
    };
    async function run() {
      if (running) return;
      if (document.visibilityState === "visible") {
        running = true;
        await check(seen);
        running = false;
      }
      next();
    }
    // Back on the page, for example after the phone was locked: ask at once.
    document.addEventListener("visibilitychange", run);
    next();
    return () => {
      stopped = true;
      window.clearTimeout(timer);
      document.removeEventListener("visibilitychange", run);
    };
  }, [startedAt]);

  return notice ? (
    <div className="ui-column pb-2">
      <FreshnessNotice message={notice} />
    </div>
  ) : null;
}

/**
 * Keeps an open page true: a new, changed or cancelled warning is read within
 * seconds, everything else every two minutes, and a page that gets no answer says
 * so instead of showing old warnings as if they were current.
 */
export function KeepCurrent({ alerts }: { alerts: AlertsSource }) {
  return (
    <WithAlerts alerts={alerts} fallback={null}>
      {(value) => <Watch alerts={value} />}
    </WithAlerts>
  );
}
