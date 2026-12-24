import { z } from "zod";
import { STALE_FORM } from "@/lib/once";

/** The forms on one request (#1892). The lengths are those of FastAPI. */

// Browsers post a line break as two characters; the API counts one.
const words = z.string().transform((v) => v.replace(/\r\n?/gu, "\n").trim());
const MAX = 1000;
const text = (min: number, message: string) =>
  words.pipe(
    z.string().min(min, message).max(MAX, `Keep it to ${MAX} characters`)
  );
const optionalText = words
  .pipe(z.string().max(MAX, `Keep it to ${MAX} characters`))
  .transform((v) => v || null)
  .pipe(z.string().min(2, "Write a little more, or nothing").nullable());
const orNobody = <S extends z.ZodType>(schema: S) =>
  z.union([z.literal("").transform(() => null), schema]);

/** Who opened the page (`WriterField`); `handleAction` checks that it is still them. */
const writer = z.uuid(STALE_FORM);
/** How many steps the history had when the page was opened. */
const seen = z
  .string(STALE_FORM)
  .regex(/^\d{1,6}$/u, STALE_FORM)
  .transform(Number);
const shown = { writer, seen };

export const changeRequestSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("start") }),
  z.object({ change: z.literal("take"), ...shown }),
  z.object({
    change: z.literal("assign"),
    ...shown,
    assignee_user_id: orNobody(z.uuid("Choose a person")),
    team: orNobody(z.string().max(80, "Choose a team")),
  }),
  z.object({
    change: z.literal("note"),
    text: text(2, "Write the note"),
  }),
  z.object({
    change: z.literal("wait"),
    ...shown,
    answer: text(5, "Write the question"),
  }),
  z.object({ change: z.literal("complete"), ...shown, answer: optionalText }),
  z.object({ change: z.literal("approve"), ...shown, answer: optionalText }),
  z.object({
    change: z.literal("decline"),
    ...shown,
    answer: text(5, "Write the reason: the sender reads it"),
  }),
  z.object({
    change: z.literal("reject"),
    ...shown,
    answer: text(5, "Write the reason: the sender reads it"),
  }),
  z.object({
    change: z.literal("reopen"),
    ...shown,
    reason: text(5, "Say why it is opened again"),
  }),
]);
export type ChangeRequest = z.output<typeof changeRequestSchema>;
