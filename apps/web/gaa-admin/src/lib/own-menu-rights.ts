import { effectiveAccessSchema } from "@barrelsgd/api-client";
import type { MenuRights } from "@/navigation/sidebar-items";
import { NO_MENU_RIGHTS } from "@/navigation/sidebar-items";

/** Longest wait for the rights before the page is shown without the extra menu. */
export const MENU_RIGHTS_TIMEOUT_MS = 1500;

type FetchMyAccess = (
  path: string,
  parser: typeof effectiveAccessSchema,
  init: { method: "GET"; accessToken: string }
) => Promise<{ is_superuser: boolean; permission_keys: string[] }>;

/**
 * Which hidden modules come back into the signed-in person's menu. Only a hint:
 * every page and every API call checks the right itself. Never rejects, because a
 * failure may only leave a menu entry out, not stop the portal.
 */
export async function ownMenuRights(
  accessToken: string,
  {
    fetchMyAccess,
    report,
  }: {
    readonly fetchMyAccess: FetchMyAccess;
    readonly report: (error: unknown, area: string) => void;
  }
): Promise<MenuRights> {
  try {
    const access = await withinLimit(
      fetchMyAccess("/auth/access/me", effectiveAccessSchema, {
        accessToken,
        method: "GET",
      })
    );
    const may = (key: string) =>
      access.is_superuser || access.permission_keys.includes(key);
    return {
      janitor: may("janitorial.view"),
      janitorProblems:
        may("janitorial.view") && may("janitorial.shifts.manage"),
    };
  } catch (error) {
    report(error, "menu-rights");
    return NO_MENU_RIGHTS;
  }
}

/**
 * Stops waiting after the limit. Not a `signal`: `authApiFetch` replaces the
 * caller's signal with its own, longer one.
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
