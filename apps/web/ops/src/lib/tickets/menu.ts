import "server-only";

import type { TicketKind } from "@barrelsgd/api-client";
import { getOptions } from "@/lib/tickets/api";
import { ticketsOn } from "@/lib/tickets/switch";

/** A menu must not wait long for an entry that may not even be there. */
const TIMEOUT_MS = 1500;

/**
 * The team lists of the person, or null when they have no tickets: switched off, no
 * employment record, or no answer. Only a hint for menus: every page asks the API itself.
 */
export async function ticketLists(
  accessToken: string
): Promise<ReadonlySet<TicketKind> | null> {
  try {
    if (!(await ticketsOn())) return null;
    const { teams } = await getOptions(accessToken, TIMEOUT_MS);
    return new Set(teams.map(({ kind }) => kind));
  } catch {
    return null;
  }
}
