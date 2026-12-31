import "server-only";

import type { Route } from "next";
import { headers } from "next/headers";
import { redirect } from "next/navigation";
import { env } from "@/lib/env";
import { switchedOn } from "@/lib/switched-on";

/** Sends the old addresses on, and takes Janitor out of the menu (#5225). */
export const SERVICES_SWITCH = "ops-airport-services";

/** Old address here, address in Operations. */
const MOVED: readonly (readonly [string, string])[] = [
  ["/bus", "/bus"],
  ["/janitor", "/janitor"],
  ["/salesbus", "/stores"],
];

/** Where an old address of an airport service is now, or null for any other. */
export function movedServiceAddress(
  returnTo: string | null,
  opsUrl: string
): string | null {
  // A fixed base: only the path and the query of the old address go along.
  const { pathname, search } = new URL(returnTo ?? "/", "http://old.invalid");
  for (const [from, to] of MOVED) {
    if (pathname === from || pathname.startsWith(`${from}/`)) {
      const target = new URL(opsUrl);
      target.pathname = `${to}${pathname.slice(from.length)}`;
      target.search = search;
      return target.toString();
    }
  }
  return null;
}

/** Without the address of Operations the pages stay here, and so does the menu item. */
export async function servicesMoved(): Promise<boolean> {
  return (
    env.OPS_APP_URL !== undefined &&
    (await switchedOn([SERVICES_SWITCH])).has(SERVICES_SWITCH)
  );
}

/**
 * For the layout of each service, while the switch is on (the layout asks). The same
 * people are let in there.
 */
export async function forwardMovedService(): Promise<void> {
  if (!env.OPS_APP_URL) return;
  const target = movedServiceAddress(
    (await headers()).get("x-return-to"),
    env.OPS_APP_URL
  );
  // Another site: not one of the typed addresses of this app.
  if (target) redirect(target as Route);
}
