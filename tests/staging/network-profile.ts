/**
 * The slow-phone network profile for the staging journeys (#2905). Pure data
 * and parsing, so it is unit-tested without a browser. The numbers are the
 * baseline measured on #2872 (8 Dec 2026): slow 3G, 400 ms latency and 400
 * kbit/s each way.
 */
export interface NetworkConditions {
  /** Download throughput in bytes per second. */
  downloadThroughput: number;
  /** Round-trip latency added to every request, in milliseconds. */
  latency: number;
  offline: false;
  /** Upload throughput in bytes per second. */
  uploadThroughput: number;
}

/** 400 kbit/s in bytes per second (the DevTools protocol takes bytes). */
const SLOW_BYTES_PER_SECOND = (400 * 1000) / 8;

export const SLOW_NETWORK: NetworkConditions = {
  latency: 400,
  downloadThroughput: SLOW_BYTES_PER_SECOND,
  uploadThroughput: SLOW_BYTES_PER_SECOND,
  offline: false,
};

/** Nothing painted within this time is a hard failure on the slow profile. */
export const SLOW_PAINT_DEADLINE_MS = 30_000;

export type NetworkProfileName = "none" | "slow";

/**
 * Reads NETWORK_PROFILE. Unset or empty means no throttling; "slow" selects the
 * slow profile; anything else throws so a typo cannot silently run unthrottled.
 */
export function parseNetworkProfile(
  value: string | undefined
): NetworkProfileName {
  const name = (value ?? "").trim().toLowerCase();
  if (name === "" || name === "none") {
    return "none";
  }
  if (name === "slow") {
    return "slow";
  }
  throw new Error(
    `NETWORK_PROFILE must be "slow" or unset, got "${value ?? ""}"`
  );
}

/** The conditions to emulate for a profile, or undefined for none. */
export function conditionsFor(
  name: NetworkProfileName
): NetworkConditions | undefined {
  return name === "slow" ? SLOW_NETWORK : undefined;
}

/** True when a page is wider than the viewport (a sideways scroll). */
export function scrollsSideways(metrics: {
  scrollWidth: number;
  clientWidth: number;
}): boolean {
  // One pixel of rounding is not a scroll.
  return metrics.scrollWidth > metrics.clientWidth + 1;
}
