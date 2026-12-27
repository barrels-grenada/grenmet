"use client";

import type {
  CarparkFullness,
  CarparkVisitorView,
} from "@barrelsgd/api-client";
import { useEffect, useState } from "react";
import { loadCarParks } from "@/lib/car-parks-api";
import { env } from "@/lib/env";
import { reportError } from "@/lib/report-error";

/** Often enough for a page left open, seldom enough for one shared connection. */
const REFRESH_MS = 120_000;

const WORDS: Record<CarparkFullness, string> = {
  closed: "Closed",
  full: "Full",
  nearly_full: "Nearly full",
  spaces: "Spaces available",
};

const TIME = new Intl.DateTimeFormat("en-GB", {
  hour: "numeric",
  hour12: true,
  minute: "2-digit",
  timeZone: "America/Grenada",
});

/**
 * How full each car park was when staff last looked. The page says enough without it, so
 * it shows nothing while loading, when the airport shows no car park, and after a
 * failure: an old answer must not stay on the page as if it were new.
 */
export function CarParkStatus() {
  const [carParks, setCarParks] = useState<readonly CarparkVisitorView[]>([]);

  useEffect(() => {
    let cancelled = false;
    let failing = false;
    let turn = 0;
    let answeredAt = 0;
    // A page that comes back after hours must not show the old answer meanwhile.
    const dropOldAnswer = () => {
      if (Date.now() - answeredAt > 2 * REFRESH_MS) {
        setCarParks([]);
      }
    };
    const refresh = async () => {
      if (document.visibilityState !== "visible") {
        return;
      }
      turn += 1;
      const mine = turn;
      dropOldAnswer();
      try {
        const answer = await loadCarParks(env.NEXT_PUBLIC_API_URL);
        // A slow answer must not replace a newer one.
        if (!cancelled && mine === turn) {
          failing = false;
          answeredAt = Date.now();
          setCarParks(answer);
        }
      } catch (error) {
        if (cancelled || mine !== turn) {
          return;
        }
        // One report for one spell of failures, not one every two minutes.
        if (!failing) {
          reportError(error, "mbia-car-parks");
        }
        failing = true;
        setCarParks([]);
      }
    };
    void refresh();
    const timer = window.setInterval(() => void refresh(), REFRESH_MS);
    const onVisible = () => void refresh();
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", onVisible);
    };
  }, []);

  if (carParks.length === 0) {
    return null;
  }
  return (
    <section
      aria-labelledby="car-parks-now"
      className="border-gaa-rule bg-gaa-mist mb-10 rounded-xl border p-6"
    >
      <h2
        className="font-display text-gaa-navy text-2xl font-semibold"
        id="car-parks-now"
      >
        Car parks now
      </h2>
      <ul className="divide-gaa-rule mt-4 divide-y">
        {carParks.map((park) => (
          <li
            className="flex flex-col gap-1 py-4 sm:flex-row sm:justify-between sm:gap-6"
            key={park.name}
          >
            <div className="min-w-0">
              <p className="text-gaa-ink font-semibold break-words">
                {park.name}
              </p>
              <p className="text-gaa-muted text-sm break-words">{park.place}</p>
            </div>
            <div className="shrink-0 sm:text-right">
              <p className="text-gaa-navy text-lg font-semibold">
                {park.level === null ? "Not known" : WORDS[park.level]}
              </p>
              <p className="text-gaa-muted text-sm">
                {park.recorded_at === null
                  ? "No recent check"
                  : `Checked at ${TIME.format(new Date(park.recorded_at))}`}
              </p>
            </div>
          </li>
        ))}
      </ul>
      <p className="text-gaa-muted mt-2 text-sm">
        Airport staff record this by hand, so it can change before you arrive.
      </p>
    </section>
  );
}
