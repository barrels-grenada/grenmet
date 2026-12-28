import { createHash } from "node:crypto";
import type { SenderRequestDetail } from "@barrelsgd/api-client";
import { z } from "zod";
import {
  EXPIRED_NOTE_FORM,
  MISSING_NOTE_KEY,
  retryWindowEnded,
  STALE_FORM,
  writer,
} from "@/lib/once";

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

/** How many steps the history had when the page was opened. */
const seen = z
  .string(STALE_FORM)
  .regex(/^\d{1,6}$/u, STALE_FORM)
  .transform(Number);
/** The found items the page showed (`itemsPrint`). */
const FINGERPRINT = /^[0-9a-f]{64}$/u;
const items = z
  .string(STALE_FORM)
  .max(4000, STALE_FORM)
  .regex(/^(?:[0-9a-f]{64}|[\w,]*\/[\w,]*)$/u, STALE_FORM);
const shown = { writer, seen, items };

/** What FastAPI compares with the request as it is now. */
export function seenOf(form: { items: string; seen: number }) {
  if (FINGERPRINT.test(form.items)) {
    return {
      collected_item_ids: [],
      found_item_ids: [],
      history: form.seen,
      items_fingerprint: form.items,
    };
  }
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
  const snapshot = [found_item_ids, collected_item_ids]
    .map((ids) => [...ids].sort().join(","))
    .join("/");
  return createHash("sha256").update(snapshot).digest("hex");
}

export const changeRequestSchema = z.discriminatedUnion("change", [
  z.object({
    change: z.literal("start"),
    ...shown,
    assignee_user_id: orNobody(z.uuid(STALE_FORM)).optional(),
  }),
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
    request: z.uuid(MISSING_NOTE_KEY),
    opened_at: z.iso
      .datetime(EXPIRED_NOTE_FORM)
      .refine((openedAt) => !retryWindowEnded(openedAt), EXPIRED_NOTE_FORM),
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
