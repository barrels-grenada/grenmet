/**
 * What the shared guards need to know about the tickets (#5245): which page holds a
 * form, and the words of each outcome.
 */

const ID = "[0-9a-fA-F-]{36}";

/** The pages that show a form's outcome once. */
export const TICKET_PAGE = new RegExp(
  `^/tickets(?:/(?:new|${ID}|team/[a-z]{1,20}))?$`,
  "u"
);

const STEP_POST = new RegExp(`^/api/tickets/(${ID})/[a-z-]{1,20}$`, "u");

/** The page a write route's form is on, or null for another part of the app. */
export function ticketFormPage(pathname: string): string | null {
  if (pathname === "/api/tickets/new") return "/tickets/new";
  const step = STEP_POST.exec(pathname);
  return step ? `/tickets/${step[1]}` : null;
}

/** Form codes for the flash cookie, with what a success reads as. */
export const TICKET_SUBJECT = {
  "ticket-new":
    "Reported. The team has it now. You get a notice when somebody answers or when it is done.",
  "ticket-assign": "Saved. The ticket is being handled.",
  "ticket-pass-on": "Passed on. The other team has the ticket now.",
  "ticket-finish":
    "The ticket is done. The person who reported it gets a notice.",
  "ticket-reopen": "The ticket is open again. The team gets a notice.",
  "ticket-withdraw": "The ticket is closed.",
  "ticket-write": "Message sent.",
} as const;
