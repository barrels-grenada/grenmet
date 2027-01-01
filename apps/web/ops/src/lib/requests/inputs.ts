import type { SenderRequestDetail } from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId, STALE_FORM, writer } from "@/lib/once";

/** The forms on one request (#1892). The lengths are those of FastAPI. */

/** When the page made the key, within the API's 24-hour retry window. */
export function retryOpenedAt(message: string) {
  return z.iso
    .datetime(message)
    .refine(
      (value) => Date.now() - Date.parse(value) < 24 * 60 * 60 * 1000,
      message
    );
}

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

/** How many steps the history had when the page was opened. */
const seen = z
  .string(STALE_FORM)
  .regex(/^\d{1,6}$/u, STALE_FORM)
  .transform(Number);
// Two lists of 200 IDs of up to 40 characters, with commas and a slash.
const MAX_ITEMS_PRINT = 2 * (200 * 40 + 199) + 1;
/** The found items the page showed (`itemsPrint`). */
const items = z
  .string(STALE_FORM)
  .max(MAX_ITEMS_PRINT, STALE_FORM)
  .regex(/^[\w,]*\/[\w,]*$/u, STALE_FORM);
const shown = { writer, seen, items };

/** What FastAPI compares with the request as it is now. */
export function seenOf(form: { items: string; seen: number }) {
  const [found = [], collected = []] = form.items
    .split("/")
    .map((ids) => ids.split(",").filter(Boolean));
  return {
    collected_item_ids: collected,
    found_item_ids: found,
    history: form.seen,
  };
}

/** Matching and handing over write no history, so the forms carry this as well. */
export function itemsPrint({
  collected_item_ids,
  found_item_ids,
}: Pick<SenderRequestDetail, "collected_item_ids" | "found_item_ids">): string {
  return [found_item_ids, collected_item_ids]
    .map((ids) => ids.join(","))
    .join("/");
}

export const changeRequestSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("start"), ...shown }),
  z.object({ change: z.literal("take"), ...shown }),
  z.object({
    change: z.literal("assign"),
    ...shown,
    assignee_user_id: orNobody(z.uuid("Choose a person")),
    team: orNobody(z.string().max(80, "Choose a team")),
  }),
  z.object({
    change: z.literal("note"),
    writer,
    text: text(2, "Write the note"),
    request: requestId.unwrap(),
    opened_at: retryOpenedAt(
      "Check the notes before sending from a fresh form."
    ),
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
    answer: text(5, "Write the reason"),
  }),
  z.object({
    change: z.literal("reject"),
    ...shown,
    answer: text(5, "Write the reason"),
  }),
  z.object({
    change: z.literal("reopen"),
    ...shown,
    reason: text(5, "Say why it is opened again"),
  }),
]);
export type ChangeRequest = z.output<typeof changeRequestSchema>;
