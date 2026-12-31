import { handleAction } from "@/lib/action-route";
import { keptTextPage } from "@/lib/safety/kept-text";
import { reportTicket } from "@/lib/tickets/changes";
import { reportSchema } from "@/lib/tickets/inputs";
import { TICKET_UNSURE } from "@/lib/tickets/refusals";

export const dynamic = "force-dynamic";

const FORM = "/tickets/new";
/** Tickets stand beside the organisations, so there is none in the address. */
const NO_ORG = Promise.resolve({ org: "" });

/** Report something that is broken, missing or unclear. */
export function POST(request: Request) {
  return handleAction(
    request,
    NO_ORG,
    reportSchema,
    "ticket-new",
    (token, _org, input) => reportTicket(token, input),
    FORM,
    undefined,
    keptTextPage(FORM, TICKET_UNSURE)
  );
}
