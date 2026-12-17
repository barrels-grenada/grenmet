"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";

/** The key `POST /api/v1/cap/escalations` requires (#3424). */
export const ESCALATE_PERMISSION = "cap.alert.escalate";

/**
 * Whether the signed-in account may raise a GMS alert to a warning draft.
 * False until access has loaded. The API still refuses everyone else, so a
 * stale button cannot widen access. The server checks the role grant without
 * assignment scope, so this matches it with the all-scope keys.
 */
export function useCanRaiseToWarning(): boolean {
  const access = useAuthGetEffectiveAccess();
  return (
    access.data?.is_superuser === true ||
    access.data?.all_scope_permission_keys?.includes(ESCALATE_PERMISSION) ===
      true
  );
}
