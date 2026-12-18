"use client";

import { useAuthGetEffectiveAccess } from "@barrelsgd/api-client";

/** eRegister action keys split from the broad register keys (#3424). */
export type EregisterActionKey =
  | "eregister.bufr.override"
  | "eregister.days.review"
  | "eregister.stations.manage"
  | "eregister.stations.sending"
  | "eregister.observations.accept"
  | "eregister.observations.reject"
  | "eregister.observations.reopen"
  | "eregister.observations.review"
  | "eregister.observations.correct"
  | "eregister.observations.email"
  | "eregister.observations.publish"
  | "eregister.qc_limits.set"
  | "eregister.missing_hours.recover";

/** Weather product action keys split from the grade policy (#3424 B1). */
export type WeatherActionKey =
  | "wxproducts.products.draft"
  | "wxproducts.products.publish"
  | "wxproducts.products.withdraw"
  | "wxproducts.systems.create"
  | "nhc.pulls.create"
  | "nhc.points.sample";

type ActionKey = EregisterActionKey | WeatherActionKey;

interface EffectiveAccess {
  is_superuser: boolean;
  permission_keys: string[];
}

/** Whether the signed-in account holds `key`; false until access has loaded. */
export function holdsKey(
  access: EffectiveAccess | undefined,
  key: ActionKey
): boolean {
  if (!access) return false;
  return access.is_superuser || access.permission_keys.includes(key);
}

const REGISTER_ACCESS_KEYS = [
  "eregister.observe",
  "eregister.qc",
  "eregister.send",
];

/** Whether the account holds one of the broad register read keys the API accepts. */
export function holdsRegisterAccess(
  access: EffectiveAccess | undefined
): boolean {
  if (!access) return false;
  return (
    access.is_superuser ||
    REGISTER_ACCESS_KEYS.some((key) => access.permission_keys.includes(key))
  );
}

/**
 * Checks one action key (eRegister or weather) per button. The server re-checks every call;
 * this only hides an action it would refuse, so nothing shows before access loads.
 */
export function useEregisterCan(): (key: ActionKey) => boolean {
  const access = useAuthGetEffectiveAccess();
  return (key) => holdsKey(access.data, key);
}

/** Whether the register read keys are held; false until access has loaded. */
export function useRegisterAccess(): boolean {
  const access = useAuthGetEffectiveAccess();
  return holdsRegisterAccess(access.data);
}
