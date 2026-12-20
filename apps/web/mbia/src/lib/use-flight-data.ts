"use client";

import { useEffect, useState } from "react";
import { env } from "@/lib/env";
import type { FlightData } from "@/lib/flights";
import { SAMPLE_DATA } from "@/lib/flights";
import { loadFlightData } from "@/lib/live-flights";

/**
 * The flight board for a static page. The prerendered HTML and the first render
 * carry the labelled sample board; once the browser has fetched the live board
 * from FastAPI it replaces the sample. If the API is down or has no live data
 * the visitor keeps the labelled sample.
 */
export function useFlightData(): FlightData {
  const [data, setData] = useState<FlightData>(SAMPLE_DATA);
  useEffect(() => {
    let cancelled = false;
    loadFlightData(env.NEXT_PUBLIC_API_URL)
      .then((loaded) => {
        if (!cancelled) {
          setData(loaded);
        }
      })
      .catch(() => {
        // loadFlightData already falls back to the sample; nothing to show.
      });
    return () => {
      cancelled = true;
    };
  }, []);
  return data;
}
