import type { EffectiveAccess } from "@barrelsgd/api-client";
import type { MenuRights } from "@/navigation/sidebar-items";
import { NO_MENU_RIGHTS } from "@/navigation/sidebar-items";

/** Longest wait for the rights before the page is shown without the extra menu. */
export const MENU_RIGHTS_TIMEOUT_MS = 1500;

type ReadMyAccess = (
  accessToken: string
) => Promise<Pick<EffectiveAccess, "is_superuser" | "permission_keys">>;

/**
 * Which rights-dependent entries are in the signed-in person's menu. Only a hint:
 * every page and every API call checks the right itself. Never rejects, because a
 * failure may only leave a menu entry out, not stop the portal.
 */
export async function ownMenuRights(
  accessToken: string,
  {
    readMyAccess,
    report,
  }: {
    readonly readMyAccess: ReadMyAccess;
    readonly report: (error: unknown, area: string) => void;
  }
): Promise<MenuRights> {
  try {
    const access = await withinLimit(readMyAccess(accessToken));
    const may = (key: string) =>
      access.is_superuser || access.permission_keys.includes(key);
    return {
      janitor: may("janitorial.view"),
      janitorProblems:
        may("janitorial.view") && may("janitorial.shifts.manage"),
      qualityLimits: may("eregister.qc_limits.read"),
      qualityMetrics: may("eregister.qms.read"),
    };
  } catch (error) {
    report(error, "menu-rights");
    return NO_MENU_RIGHTS;
  }
}

/**
 * Stops waiting after the limit. The request itself has its
 * own, longer limit.
 */
async function withinLimit<T>(work: Promise<T>): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const limit = new Promise<never>((_resolve, reject) => {
    timer = setTimeout(
      () => reject(new Error("The menu rights took too long")),
      MENU_RIGHTS_TIMEOUT_MS
    );
  });
  try {
    return await Promise.race([work, limit]);
  } finally {
    clearTimeout(timer);
  }
}
