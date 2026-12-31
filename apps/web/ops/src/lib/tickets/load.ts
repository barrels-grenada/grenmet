import "server-only";

import { redirect } from "next/navigation";
import { listMyMemberships, OpsApiError } from "@/lib/api";
import { hasSafety } from "@/lib/safety/load";

export type Failed = "no-access" | "not-found" | "unavailable";

/**
 * One read of a page: its answer, or why there is none. A session that ended goes to
 * sign-in and comes back to `here`.
 */
export async function load<T>(
  here: string,
  read: () => Promise<T>
): Promise<{ data: T; kind: "ok" } | { kind: Failed }> {
  try {
    return { data: await read(), kind: "ok" };
  } catch (error) {
    const status = error instanceof OpsApiError ? error.status : 0;
    if (status === 401) {
      redirect(`/signin?${new URLSearchParams({ returnTo: here })}`);
    }
    if (status === 403) return { kind: "no-access" };
    // 422: the address holds something that is no ticket.
    if (status === 404 || status === 422) return { kind: "not-found" };
    return { kind: "unavailable" };
  }
}

/** Where this person can report something unsafe; empty when that is not here. */
export async function safetyReports(
  accessToken: string
): Promise<{ name: string; url: string }[]> {
  try {
    const active = (await listMyMemberships(accessToken)).filter(
      ({ status }) => status === "active"
    );
    const reports = await Promise.all(
      active.map(async ({ organisation: { name, slug } }) =>
        (await hasSafety(accessToken, slug))
          ? [{ name, url: `/${encodeURIComponent(slug)}/safety/new` }]
          : []
      )
    );
    return reports.flat();
  } catch {
    return [];
  }
}
