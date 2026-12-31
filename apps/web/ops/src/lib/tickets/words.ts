import type {
  TicketAction,
  TicketKind,
  TicketPerson,
  TicketState,
} from "@barrelsgd/api-client";

/** The kinds of ticket, in the order of the form. The API decides which are open. */
export const KINDS: Record<
  TicketKind,
  { examples: string; name: string; team: string }
> = {
  computers: {
    name: "Computers and phones",
    examples: "A computer, a printer, a phone, the network or a password.",
    team: "IT Services",
  },
  other: {
    name: "Something else",
    examples: "Anything that fits nowhere else, or when you are not sure.",
    team: "Duty manager",
  },
};

export const STATES: Record<TicketState, string> = {
  received: "Received",
  in_progress: "Being handled",
  done: "Done",
  withdrawn: "No longer needed",
};

export const NO_NAME = "No name on the account";

/** A person as the reader knows them. */
export function nameOf(person: TicketPerson | null, me: string): string {
  if (person?.id === me) return "You";
  return person?.name ?? NO_NAME;
}

/** One line of the history, without the text that was written. */
export function whatHappened(
  event: {
    action: TicketAction;
    author: TicketPerson;
    kind: TicketKind | null;
    person: TicketPerson | null;
  },
  me: string
): string {
  const who = nameOf(event.author, me);
  switch (event.action) {
    case "reported":
      return `${who} reported it`;
    case "assigned":
      if (event.person?.id === event.author.id) return `${who} took it`;
      return `${who} gave it to ${event.person?.id === me ? "you" : nameOf(event.person, me)}`;
    case "passed_on":
      return `${who} passed it on to ${event.kind ? KINDS[event.kind].team : "another team"}`;
    case "message":
      return `${who} wrote`;
    case "finished":
      return `${who} finished it`;
    case "reopened":
      return `${who} opened it again`;
    case "withdrawn":
      return `${who} no longer ${who === "You" ? "need" : "needs"} it`;
    default:
      return `${who} changed it`;
  }
}

/** Where a ticket stands, in one sentence for the top of its page. */
export function standing(
  ticket: {
    assignee: TicketPerson | null;
    kind: TicketKind;
    state: TicketState;
  },
  me: string
): string {
  const { team } = KINDS[ticket.kind];
  switch (ticket.state) {
    case "in_progress":
      if (!ticket.assignee) return `${team} is handling it.`;
      return ticket.assignee.id === me
        ? "You are handling it."
        : `${nameOf(ticket.assignee, me)} is handling it.`;
    case "done":
      return "It is done.";
    case "withdrawn":
      return "It is closed, because it is no longer needed.";
    default:
      return `It is on the list of ${team}. Nobody has taken it yet.`;
  }
}
