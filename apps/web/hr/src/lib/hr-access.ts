import "server-only";

import { authGetEffectiveAccessStatus200Schema } from "@barrelsgd/api-client";
import { authApiFetch } from "@barrelsgd/auth/server";
import { cache } from "react";
import { getAuthConfig } from "@/lib/auth-config";
import { reportError } from "@/lib/report-error";

export type PermissionLoad =
  | { ok: true; keys: ReadonlySet<string>; superuser?: boolean }
  | { ok: false };

/**
 * The permission keys the signed-in person holds (`GET /auth/access/me`). The
 * shell uses them only to decide which links to show. Hiding a link is cosmetic:
 * every page and every API call checks access again. The read is not per
 * organisation (it merges the person's live assignments), so a key held in
 * another organisation can show a link here; the page then refuses. A failed read is reported
 * and answers `ok: false`, so the shell then offers only the links every
 * employee has.
 */
export const loadMyPermissionKeys = cache(
  async (accessToken: string): Promise<PermissionLoad> => {
    try {
      const access = await authApiFetch(
        getAuthConfig(),
        "/auth/access/me",
        {
          parse: (payload: unknown) =>
            authGetEffectiveAccessStatus200Schema.parse(payload),
        },
        { accessToken }
      );
      return {
        ok: true,
        superuser: access.is_superuser,
        keys: new Set([
          ...access.permission_keys,
          ...(access.all_scope_permission_keys ?? []),
        ]),
      };
    } catch (error) {
      reportError(error, "hr-shell-access");
      return { ok: false };
    }
  }
);

/** Whether to offer something that needs this permission. The API checks it again. */
export function mayDo(access: PermissionLoad, key: string): boolean {
  return access.ok && (access.superuser === true || access.keys.has(key));
}
