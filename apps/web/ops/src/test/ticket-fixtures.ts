import type {
  TicketDetailPublic,
  TicketEventPublic,
} from "@barrelsgd/api-client";

export const ME = "00000000-0000-4000-8000-000000000001";
export const OTHER = "00000000-0000-4000-8000-000000000002";
export const TICKET = "00000000-0000-4000-8000-0000000000f1";
export const REQUEST = "00000000-0000-4000-8000-0000000000aa";
const AT = "2027-01-04T12:00:00Z";

const me = { id: ME, name: "Ada Joseph" };
const other = { id: OTHER, name: "Ben Charles" };

export function anEvent(
  over: Partial<TicketEventPublic> = {}
): TicketEventPublic {
  return {
    action: "reported",
    at: AT,
    author: me,
    id: "00000000-0000-4000-8000-0000000000e1",
    kind: null,
    person: null,
    text: null,
    ...over,
  };
}

const NOTHING: TicketDetailPublic["can"] = {
  assign: false,
  finish: false,
  pass_on: false,
  reopen: false,
  withdraw: false,
  write: false,
};

/** My own new ticket, unless told otherwise. */
export function aTicket({
  can,
  ...over
}: Partial<Omit<TicketDetailPublic, "can">> & {
  can?: Partial<TicketDetailPublic["can"]>;
} = {}): TicketDetailPublic {
  return {
    assignee: null,
    events: [anEvent()],
    id: TICKET,
    is_mine: true,
    kind: "computers",
    place: "Check-in, desk 3",
    reference: "T-12",
    reported_at: AT,
    reporter: me,
    state: "received",
    state_changed_at: AT,
    version: 3,
    what: "The bag tag printer prints nothing",
    ...over,
    can: { ...NOTHING, ...can },
  };
}

/** The same ticket as its team sees it: somebody else reported it. */
export const forTheTeam = (
  over: Parameters<typeof aTicket>[0] = {}
): TicketDetailPublic =>
  aTicket({
    is_mine: false,
    reporter: other,
    ...over,
    can: {
      assign: true,
      finish: true,
      pass_on: true,
      write: true,
      ...over.can,
    },
  });
