"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";

/** The key `POST /api/v1/cap/escalations` requires (#3424). */
export const ESCALATE_PERMISSION = "cap.alert.escalate";

/**
 * Whether the signed-in account may raise a GMS alert to a warning draft.
 * False until access has loaded. The server's require_permission also accepts
 * department- and self-scoped grants, but the UI deliberately shows the button
 * only for all-scope grants (or a superuser), so it fails closed. The API still
 * refuses everyone else, so a stale button cannot widen access.
 */
export function useCanRaiseToWarning(): boolean {
  const access = useAuthGetEffectiveAccess();
  return (
    access.data?.is_superuser === true ||
    access.data?.all_scope_permission_keys?.includes(ESCALATE_PERMISSION) ===
      true
  );
}
