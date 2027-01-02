import "server-only";

import type { TicketDetailPublic } from "@barrelsgd/api-client";
import type { z } from "zod";
import type { ActionResult } from "@/lib/actions";
import type { FormKind } from "@/lib/notice";
import * as api from "@/lib/tickets/api";
import type { reportSchema } from "@/lib/tickets/inputs";
import {
  assignSchema,
  finishSchema,
  passOnSchema,
  reopenSchema,
  withdrawSchema,
  writeSchema,
} from "@/lib/tickets/inputs";
import { TICKET_SUBJECT } from "@/lib/tickets/pages";
import { refusal } from "@/lib/tickets/refusals";

const pageOf = (id: string) => `/tickets/${encodeURIComponent(id)}`;

async function run(
  form: keyof typeof TICKET_SUBJECT,
  step: () => Promise<TicketDetailPublic | null>
): Promise<ActionResult> {
  try {
    const ticket = await step();
    const message = TICKET_SUBJECT[form];
    return ticket
      ? { kind: "ok", message, to: pageOf(ticket.id) }
      : { gone: true, kind: "ok", message, to: "/tickets" };
  } catch (error) {
    return refusal(error);
  }
}

/** Report something (`POST /staff-tickets`). */
export function reportTicket(
  token: string,
  { request, ...body }: z.output<typeof reportSchema>
) {
  return run("ticket-new", () => api.report(token, { ...body, once: request }));
}

interface Step<S extends z.ZodType> {
  form: FormKind;
  run: (token: string, id: string, input: z.output<S>) => Promise<ActionResult>;
  schema: S;
}

function step<S extends z.ZodType>(
  form: keyof typeof TICKET_SUBJECT,
  schema: S,
  send: (
    token: string,
    id: string,
    input: z.output<S>
  ) => Promise<TicketDetailPublic | null>
): Step<S> {
  return {
    form,
    run: (token, id, input) => run(form, () => send(token, id, input)),
    schema,
  };
}

/** The steps of one ticket, by the last part of their address. */
export const STEPS = {
  assign: step("ticket-assign", assignSchema, api.assign),
  finish: step("ticket-finish", finishSchema, api.finish),
  "pass-on": step("ticket-pass-on", passOnSchema, api.passOn),
  reopen: step("ticket-reopen", reopenSchema, api.reopen),
  withdraw: step("ticket-withdraw", withdrawSchema, api.withdraw),
  write: step("ticket-write", writeSchema, (token, id, { request, ...body }) =>
    api.write(token, id, { ...body, once: request })
  ),
} as const;

export const isStep = (name: string): name is keyof typeof STEPS =>
  Object.hasOwn(STEPS, name);
