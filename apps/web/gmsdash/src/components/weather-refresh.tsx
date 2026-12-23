"use client";

import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";

const REFRESH_MS = 60_000;
/** No new page this long after asking for one: say so. */
const STALE_AFTER_MS = 15_000;
const CHECK_TIMEOUT_MS = 10_000;

/**
 * Key just this component by the server render time. refresh() returns void,
 * so a new render clears the deadline even if the weather hasn't changed.
 * The picker and the rest of the page keep their state.
 *
 * It asks `/api/refresh-check` first: when router.refresh() cannot reach the
 * server, Next.js loads the whole address again and the browser's own error
 * page takes the place of the weather and of what a person chose.
 */
export function WeatherRefresh() {
  const router = useRouter();
  const [stale, setStale] = useState(false);

  useEffect(() => {
    let deadline: number | undefined;
    let checking = false;
    let closed = false;
    const refresh = async () => {
      if (checking || document.visibilityState !== "visible") return;
      checking = true;
      deadline ??= window.setTimeout(() => setStale(true), STALE_AFTER_MS);
      try {
        const answer = await fetch("/api/refresh-check", {
          cache: "no-store",
          signal: AbortSignal.timeout(CHECK_TIMEOUT_MS),
        });
        if (!answer.ok) throw new Error(`status ${answer.status}`);
        if (!closed) router.refresh();
      } catch {
        if (!closed) setStale(true);
      } finally {
        checking = false;
      }
    };
    const timer = window.setInterval(refresh, REFRESH_MS);
    document.addEventListener("visibilitychange", refresh);
    return () => {
      closed = true;
      window.clearInterval(timer);
      window.clearTimeout(deadline);
      document.removeEventListener("visibilitychange", refresh);
    };
  }, [router]);

  // Fixed, so it is also seen beside an old age further down, and nothing moves.
  return stale ? (
    <p
      className="bg-card border-destructive text-destructive fixed inset-x-4 bottom-20 z-40 mx-auto max-w-xl rounded-md border px-4 py-3 text-sm font-medium shadow-lg md:bottom-4"
      role="alert"
    >
      Could not refresh. Weather information and observation ages may be out of
      date.
    </p>
  ) : null;
}
