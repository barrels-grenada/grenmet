"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import type { FlightData } from "@/lib/flights";
import { loadFlightData } from "@/lib/live-flights";

/**
 * The movements that the API has, or null: before the browser has asked, when
 * the API has none, and when it is down. The prerendered page has null.
 */
export function useFlightData(): FlightData | null {
  const [data, setData] = useState<FlightData | null>(null);
  useEffect(() => {
    let cancelled = false;
    loadFlightData(env.NEXT_PUBLIC_API_URL)
      .then((loaded) => {
        if (!cancelled) {
          setData(loaded);
        }
      })
      .catch(() => {
        // loadFlightData already answers null on a failure; nothing to show.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return data;
}
