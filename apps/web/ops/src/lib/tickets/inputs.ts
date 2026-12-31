import { ticketKind } from "@barrelsgd/api-client";
import { z } from "zod";
import { STALE_FORM } from "@/lib/once";

/** Limits mirror `apps/api/fastapi/src/staff_tickets/schemas.py`. */
export const WHAT_MAX = 2000;
export const PLACE_MAX = 200;

/**
 * Browsers post a line break as two characters; the API counts one. Pasted text can
 * hold an invisible NUL, which cannot be stored.
 */
const clean = (typed: string) =>
  typed.replaceAll("\0", "").replace(/\r\n?/gu, "\n").trim();

const text = (ask: string) =>
  z
    .string(ask)
    .transform(clean)
    .pipe(
      z
        .string()
        .min(3, ask)
        .max(WHAT_MAX, "That is too long: use up to 2,000 characters.")
    );

const kind = z.enum(ticketKind, "Choose what it is about.");
const request = z.uuid(STALE_FORM);
const version = z.coerce.number(STALE_FORM).int(STALE_FORM).min(1, STALE_FORM);

export const reportSchema = z.object({
  kind,
  place: z
    .string("Say where it is.")
    .transform(clean)
    .pipe(
      z
        .string()
        .min(2, "Say where it is.")
        .max(PLACE_MAX, "The place is too long: use up to 200 characters.")
    ),
  request,
  what: text("Say in a few words what is wrong."),
});

export const assignSchema = z.object({
  person_id: z.uuid("Choose who takes it."),
  version,
});

export const passOnSchema = z.object({
  kind,
  text: z
    .string()
    .optional()
    .transform((v) => (v && clean(v)) || undefined)
    .pipe(
      z
        .string()
        .min(3, "Write a few words, or leave it empty.")
        .max(WHAT_MAX, "That is too long: use up to 2,000 characters.")
        .optional()
    ),
  version,
});

export const finishSchema = z.object({
  text: text("Say in a few words what was done."),
  version,
});

export const reopenSchema = z.object({
  text: text("Say in a few words what is still wrong."),
  version,
});

export const withdrawSchema = z.object({ version });

export const writeSchema = z.object({
  /** The team that the page named: no other one gets the message. */
  kind: z.enum(ticketKind, STALE_FORM),
  request,
  text: text("Write a message."),
});
