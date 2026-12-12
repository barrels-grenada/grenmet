"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";

/** eRegister action keys split from the broad register keys (#3424). */
export type EregisterActionKey =
  | "eregister.bufr.override"
  | "eregister.days.review"
  | "eregister.stations.manage"
  | "eregister.observations.accept"
  | "eregister.observations.reject"
  | "eregister.observations.reopen"
  | "eregister.observations.review"
  | "eregister.observations.correct"
  | "eregister.observations.email"
  | "eregister.observations.publish";

interface EffectiveAccess {
  is_superuser: boolean;
  permission_keys: string[];
}

/** Whether the signed-in account holds `key`; false until access has loaded. */
export function holdsKey(
  access: EffectiveAccess | undefined,
  key: EregisterActionKey
): boolean {
  if (!access) return false;
  return access.is_superuser || access.permission_keys.includes(key);
}

/**
 * Checks one eRegister action key per button. The server re-checks every call;
 * this only hides an action it would refuse, so nothing shows before access loads.
 */
export function useEregisterCan(): (key: EregisterActionKey) => boolean {
  const access = useAuthGetEffectiveAccess();
  return (key) => holdsKey(access.data, key);
}
