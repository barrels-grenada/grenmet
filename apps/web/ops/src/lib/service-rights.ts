import "server-only";

import type { EffectiveAccess } from "@barrelsgd/api-client";
import { cache } from "react";
import {
  exchangeSessionForAccessToken,
  readMyAccess,
  readSessionCookie,
} from "@/lib/server-session";

/** The airport services a person gets in the menu. */
export interface ServiceRights {
  readonly bus: boolean;
  readonly janitor: boolean;
  readonly janitorProblems: boolean;
  readonly stores: boolean;
}

export const NO_SERVICES: ServiceRights = {
  bus: false,
  janitor: false,
  janitorProblems: false,
  stores: false,
};

export const hasServices = (rights: ServiceRights | null) =>
  rights !== null && (rights.bus || rights.janitor || rights.stores);

export function serviceRights(
  access: Pick<EffectiveAccess, "is_superuser" | "permission_keys">
): ServiceRights {
  const may = (key: string) =>
    access.is_superuser || access.permission_keys.includes(key);
  const janitor = may("janitorial.view");
  return {
    bus: may("transport.view"),
    janitor,
    janitorProblems: janitor && may("janitorial.shifts.manage"),
    stores: may("stores.view"),
  };
}

/**
 * Only a hint for menus: every page and every call asks the API itself. Null when the
 * rights could not be read, which never stops a page.
 */
export const readServiceRights = cache(
  async (): Promise<ServiceRights | null> => {
    try {
      const secret = await readSessionCookie();
      if (!secret) return NO_SERVICES;
      const { access_token } = await exchangeSessionForAccessToken(
        secret,
        false
      );
      return serviceRights(await readMyAccess(access_token));
    } catch {
      return null;
    }
  }
);
