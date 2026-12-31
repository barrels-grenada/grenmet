import "server-only";

import type {
  ClientInstance,
  TicketCreate,
  TicketKind,
  TicketState,
} from "@barrelsgd/api-client";
import {
  staffTicketsAssign,
  staffTicketsFinish,
  staffTicketsGet,
  staffTicketsGetOptions,
  staffTicketsListMine,
  staffTicketsListTeam,
  staffTicketsListTeamPeople,
  staffTicketsPassOn,
  staffTicketsReopen,
  staffTicketsReport,
  staffTicketsWithdraw,
  staffTicketsWrite,
  ticketDetailPublicSchema,
  ticketListPublicSchema,
  ticketOptionsPublicSchema,
  ticketTeamPeoplePublicSchema,
} from "@barrelsgd/api-client";
import { safeId, send } from "@/lib/api";

/** How many tickets a list shows at once. */
export const PAGE_SIZE = 20;

/** Tickets need no organisation in the address: the API takes it from the employment. */
async function call<T>(
  token: string,
  parser: { parse: (payload: unknown) => T },
  operation: (client: ClientInstance) => Promise<unknown>,
  timeoutMs?: number
): Promise<T> {
  return parser.parse(await send(token, undefined, operation, timeoutMs));
}

export function getOptions(token: string, timeoutMs?: number) {
  return call(
    token,
    ticketOptionsPublicSchema,
    (client) => staffTicketsGetOptions({ client }).unwrap(),
    timeoutMs
  );
}

export function listMine(
  token: string,
  { closed, page }: { closed: boolean; page: number }
) {
  const query = { closed, page, size: PAGE_SIZE };
  return call(token, ticketListPublicSchema, (client) =>
    staffTicketsListMine({ client, query }).unwrap()
  );
}

export function listTeam(
  token: string,
  kind: TicketKind,
  filter: { mine: boolean; page: number; state: TicketState }
) {
  const query = { ...filter, size: PAGE_SIZE };
  return call(token, ticketListPublicSchema, (client) =>
    staffTicketsListTeam({ client, path: { kind }, query }).unwrap()
  );
}

export function listTeamPeople(token: string, kind: TicketKind) {
  return call(token, ticketTeamPeoplePublicSchema, (client) =>
    staffTicketsListTeamPeople({ client, path: { kind } }).unwrap()
  );
}

const at = (id: string) => ({ ticket_id: safeId(id) });

export function getTicket(token: string, id: string) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsGet({ client, path: at(id) }).unwrap()
  );
}

export function report(token: string, body: TicketCreate) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsReport({ client, body }).unwrap()
  );
}

export function assign(
  token: string,
  id: string,
  body: { person_id: string; version: number }
) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsAssign({ client, path: at(id), body }).unwrap()
  );
}

/** Null when the person can no longer open the ticket: it is with the other team. */
export function passOn(
  token: string,
  id: string,
  body: { kind: TicketKind; text?: string; version: number }
) {
  return call(token, ticketDetailPublicSchema.nullable(), (client) =>
    staffTicketsPassOn({ client, path: at(id), body }).unwrap()
  );
}

export function finish(
  token: string,
  id: string,
  body: { text: string; version: number }
) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsFinish({ client, path: at(id), body }).unwrap()
  );
}

export function reopen(
  token: string,
  id: string,
  body: { text: string; version: number }
) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsReopen({ client, path: at(id), body }).unwrap()
  );
}

export function withdraw(token: string, id: string, body: { version: number }) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsWithdraw({ client, path: at(id), body }).unwrap()
  );
}

export function write(
  token: string,
  id: string,
  body: { kind: TicketKind; once: string; text: string }
) {
  return call(token, ticketDetailPublicSchema, (client) =>
    staffTicketsWrite({ client, path: at(id), body }).unwrap()
  );
}
