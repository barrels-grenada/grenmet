import "server-only";

import type { EffectiveAccess, TicketKind } from "@barrelsgd/api-client";
import { cache } from "react";
import {
  exchangeSessionForAccessToken,
  readMyAccess,
  readSessionCookie,
} from "@/lib/server-session";
import { ticketLists } from "@/lib/tickets/menu";

/** The airport services a person gets in the menu. */
export interface ServiceRights {
  readonly bus: boolean;
  readonly janitor: boolean;
  readonly janitorProblems: boolean;
  readonly stores: boolean;
  /** Everybody with an employment record, once tickets are switched on. */
  readonly tickets: boolean;
  readonly ticketsComputers: boolean;
  readonly ticketsOther: boolean;
}

export const NO_SERVICES: ServiceRights = {
  bus: false,
  janitor: false,
  janitorProblems: false,
  stores: false,
  tickets: false,
  ticketsComputers: false,
  ticketsOther: false,
};

export const hasServices = (rights: ServiceRights | null) =>
  rights !== null &&
  (rights.bus || rights.janitor || rights.stores || rights.tickets);

export function serviceRights(
  access: Pick<EffectiveAccess, "all_scope_permission_keys" | "is_superuser">,
  /** The person's team lists; null without tickets (`ticketLists`). */
  lists: ReadonlySet<TicketKind> | null = null
): ServiceRights {
  // The API opens these with a grant for everybody only: a role that somebody holds for
  // themselves or one department would show an entry whose page refuses them.
  const may = (key: string) =>
    access.is_superuser ||
    access.all_scope_permission_keys?.includes(key) === true;
  const janitor = may("janitorial.view");
  return {
    bus: may("transport.view"),
    janitor,
    janitorProblems: janitor && may("janitorial.shifts.manage"),
    stores: may("stores.view"),
    tickets: lists !== null,
    ticketsComputers: lists?.has("computers") === true,
    ticketsOther: lists?.has("other") === true,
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
      const [access, lists] = await Promise.all([
        readMyAccess(access_token),
        ticketLists(access_token),
      ]);
      return serviceRights(access, lists);
    } catch {
      return null;
    }
  }
);
