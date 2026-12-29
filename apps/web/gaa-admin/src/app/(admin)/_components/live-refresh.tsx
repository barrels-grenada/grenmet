"use client";

import { Button } from "@barrelsgd/ui/components/ui/button";
import { Pause, Play, RefreshCw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import {
  BACKGROUND_REFRESH_COOKIE,
  BACKGROUND_REFRESH_MAX_AGE_SECONDS,
} from "@/lib/background-request";

const DEFAULT_INTERVAL_MS = 60_000;
/** Timer refreshes stop after this long without input, so an unattended page ends. */
export const IDLE_STOP_MS = 10 * 60_000;
const INPUT_EVENTS = [
  "keydown",
  "pointerdown",
  "scroll",
  "touchstart",
] as const;
const TICK_MS = 1000;
/** Set on a form while something typed in it is not sent. */
const UNSENT = "[data-unsent]";

function ago(elapsedMs: number): string {
  const seconds = Math.floor(elapsedMs / 1000);
  if (seconds < 5) {
    return "just now";
  }
  if (seconds < 60) {
    return `${seconds}s ago`;
  }
  return `${Math.floor(seconds / 60)}m ago`;
}

/**
 * Keeps the server-rendered panels current by re-running the route's data
 * fetches on an interval. Refreshes are skipped while the tab is hidden (a
 * background tab does not need fresh imagery) and while paused.
 */
interface CookieStoreLike {
  delete: (name: string) => Promise<void>;
  set: (options: {
    expires: number;
    name: string;
    path: string;
    sameSite: "lax";
    value: string;
  }) => Promise<void>;
}

/**
 * Flags (or unflags) the next requests as background through the Cookie Store API.
 * Where a browser lacks it nothing is flagged, and the ten-minute stop above is what
 * keeps an unattended page from holding the session open.
 */
function cookieStoreOrNull(): CookieStoreLike | null {
  return (globalThis as { cookieStore?: CookieStoreLike }).cookieStore ?? null;
}

async function markBackground(
  store: CookieStoreLike,
  on: boolean
): Promise<void> {
  try {
    if (on) {
      await store.set({
        expires: Date.now() + BACKGROUND_REFRESH_MAX_AGE_SECONDS * 1000,
        name: BACKGROUND_REFRESH_COOKIE,
        path: "/",
        sameSite: "lax",
        value: "1",
      });
    } else {
      await store.delete(BACKGROUND_REFRESH_COOKIE);
    }
  } catch {
    // A refused cookie only means this refresh counts as activity.
  }
}

export function LiveRefresh({
  intervalMs = DEFAULT_INTERVAL_MS,
}: {
  intervalMs?: number;
}) {
  const router = useRouter();
  const [paused, setPaused] = useState(false);
  // Set on mount, not in the initial state: the server has no clock the client
  // can agree with, and a mismatch would fail hydration.
  const [refreshedAt, setRefreshedAt] = useState<number | null>(null);
  const [now, setNow] = useState<number | null>(null);
  const [held, setHeld] = useState(false);

  const lastInput = useRef(Date.now());

  const refresh = useCallback(
    (fromTimer = false) => {
      // A timer refresh is not the person using the page: flag it so the server
      // does not count it as activity for the session's idle timeout.
      const store = cookieStoreOrNull();
      const run = () => {
        if (fromTimer && document.querySelector(UNSENT)) {
          if (store) void markBackground(store, false);
          return;
        }
        router.refresh();
        setRefreshedAt(Date.now());
        setNow(Date.now());
        if (store && fromTimer) {
          setTimeout(() => markBackground(store, false), 5000);
        }
      };
      if (store) {
        markBackground(store, fromTimer).then(run, run);
      } else {
        run();
      }
    },
    [router]
  );

  useEffect(() => {
    const touch = () => {
      lastInput.current = Date.now();
    };
    for (const name of INPUT_EVENTS) {
      window.addEventListener(name, touch, { passive: true });
    }
    return () => {
      for (const name of INPUT_EVENTS) window.removeEventListener(name, touch);
    };
  }, []);

  useEffect(() => {
    setRefreshedAt(Date.now());
    setNow(Date.now());
  }, []);

  useEffect(() => {
    if (paused) {
      return;
    }
    const id = setInterval(() => {
      if (document.hidden || Date.now() - lastInput.current > IDLE_STOP_MS) {
        return;
      }
      if (document.querySelector(UNSENT)) return;
      refresh(true);
    }, intervalMs);
    return () => clearInterval(id);
  }, [intervalMs, paused, refresh]);

  useEffect(() => {
    const id = setInterval(() => {
      setNow(Date.now());
      setHeld(document.querySelector(UNSENT) !== null);
    }, TICK_MS);
    return () => clearInterval(id);
  }, []);

  const label =
    refreshedAt === null || now === null
      ? "Live"
      : `Updated ${ago(now - refreshedAt)}`;

  return (
    <div className="flex items-center gap-2">
      <span
        aria-live="polite"
        className="text-muted-foreground text-xs tabular-nums"
      >
        {label}
        {held && !paused ? ". Waits while a form is half filled in" : ""}
      </span>
      <Button
        aria-label={paused ? "Resume auto-refresh" : "Pause auto-refresh"}
        onClick={() => setPaused((value) => !value)}
        size="icon-sm"
        variant="ghost"
      >
        {paused ? <Play /> : <Pause />}
      </Button>
      <Button
        aria-label="Refresh now"
        onClick={() => refresh()}
        size="icon-sm"
        variant="ghost"
      >
        <RefreshCw />
      </Button>
    </div>
  );
}
