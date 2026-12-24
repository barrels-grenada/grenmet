import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";

const recordId = z
  .string(STALE_FORM)
  .regex(/^[A-Za-z0-9_-]{1,100}$/u, STALE_FORM);
/** Its own id for each shown form: FastAPI needs one on every step. */
const request = requestId.unwrap();
const text = (most: number, empty: string) =>
  z
    .string(empty)
    .trim()
    .min(1, empty)
    .max(most, `Keep it to ${most} characters`);

/** The version of the order that the form was made from. */
const version = z.coerce.number(STALE_FORM).int().min(1);
const move = z.object({ request, version });

/** What can be done to a work order from its page, by the last part of the route. */
export const WORK_STEPS = {
  check: z.object({
    check: recordId,
    done: z.enum(["no", "yes"], STALE_FORM).transform((said) => said === "yes"),
    /** How often the order was opened, as the page showed it. */
    opening: version,
    request,
  }),
  close: move,
  complete: move,
  // The version alone stops a second one: FastAPI takes no key here.
  give: z.object({ person: z.uuid("Choose a person"), version }),
  note: z.object({ request, text: text(5000, "Write the note first") }),
  pause: move.extend({
    reason: text(500, "Say what the work waits for"),
    waiting_until: z
      .union([z.literal(""), z.iso.date("Choose a day")])
      .optional()
      .transform((day) => day || undefined),
  }),
  photo: z.object({ file_id: z.uuid(STALE_FORM), request }),
  return: move.extend({
    reason: text(500, "Say what is not right"),
  }),
  start: move,
  take: move,
};
export type WorkStep = keyof typeof WORK_STEPS;
export type WorkInput<S extends WorkStep> = z.output<(typeof WORK_STEPS)[S]>;

export function isWorkStep(step: string): step is WorkStep {
  return Object.hasOwn(WORK_STEPS, step);
}
