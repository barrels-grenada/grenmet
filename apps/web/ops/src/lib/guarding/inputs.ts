import { guardReportKindSchema } from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";

/** The Security forms. Limits mirror `src/guarding/schemas.py`. */

const LONG = 5000;
const REASON = 500;
const NAME = 80;
const POINTS = 60;

// Of the padding removed by clean_reason, these Hangul fillers are letters.
const FILLERS = /[\u115f\u1160\u3164\uffa0]/gu;
const READABLE = /[\p{L}\p{N}]/u;

function words(name: string, limit: number) {
  return z
    .string(`Write ${name}`)
    .transform((text) => text.replaceAll(/\r\n?/gu, "\n").trim())
    .refine(
      (text) =>
        !text.includes("\0") &&
        (!text || READABLE.test(text.replaceAll(FILLERS, ""))),
      `Use a letter or number in ${name}`
    )
    .refine(
      (text) => Array.from(text).length <= limit,
      `Keep ${name} to ${limit} characters`
    );
}
const required = (message: string, limit: number, name: string) =>
  words(name, limit).refine(Boolean, message);
const orNull = (limit: number, name: string) =>
  words(name, limit)
    .optional()
    .transform((value) => value || null);

const airport = z.string().regex(/^[A-Z]{4}$/u, "Choose an airport");
/** The airport the page showed, so the board opens there again. */
const shown = airport.optional().catch(undefined);
const revision = z.coerce.number(STALE_FORM).int().positive();
const archived = z
  .literal("on")
  .optional()
  .transform((ticked) => ticked === "on");
const relief = {
  note: orNull(1000, "the note"),
  relieves: z
    .union([z.literal(""), z.uuid()], { error: STALE_FORM })
    .optional()
    .transform((given) => given || null),
  shown,
};

export const takeSchema = z.object(relief);
export const placeSchema = z.object({
  ...relief,
  officer_id: z.uuid("Choose a person"),
});
export const leaveSchema = z.object({ note: relief.note, shown });

export const startShiftSchema = z.object({ airport });
export const handoverSchema = z.object({ note: orNull(2000, "the note") });
export const acceptSchema = z.object({
  alone_reason: orNull(REASON, "the reason"),
});

export const startRoundSchema = z.object({});
export const pointSchema = z
  .object({
    point: z.uuid(STALE_FORM),
    result: z.enum(["ok", "problem"], STALE_FORM),
    text: orNull(LONG, "the text"),
  })
  .refine((form) => form.result === "ok" || form.text, {
    message: "Say what is wrong at this point",
  });
export const finishSchema = z.object({ reason: orNull(REASON, "the reason") });

/** A `datetime-local` value read as Grenada time (UTC-4 all year). */
const localTime = z
  .string("Give the date and time")
  .regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/u, "Give the date and time")
  .transform((value) => `${value}:00-04:00`)
  .refine((value) => Number.isFinite(Date.parse(value)), "Not a real date");

export const reportSchema = z.object({
  action_taken: orNull(LONG, "what you did"),
  airport,
  happened_at: localTime,
  kind: z.enum(guardReportKindSchema.options, "Choose what it is about"),
  place: required("Say where it happened", 120, "where it happened"),
  request: requestId,
  text: required("Say what happened", LONG, "what happened"),
});
export const noteSchema = z.object({
  request: requestId,
  text: required("Write the note", LONG, "the note"),
});
export const closeSchema = z.object({
  alone_reason: orNull(REASON, "the reason"),
  outcome: required("Say how it ended", LONG, "how it ended"),
});
export const incidentSchema = z.object({
  incident_id: z.string().regex(/^inc_[0-9a-f]{16}$/u, "Choose an incident"),
});

const postDetails = {
  name: required("Give the post a name", NAME, "the post name"),
};
export const newPostSchema = z.object({ airport, ...postDetails });
export const editPostSchema = z.object({ ...postDetails, archived, revision });

const AT = /^at_([A-Z]{4})$/u;
/** One tick for each airport (`at_TGPY`), and the airports the page showed. */
export const airportsSchema = z
  .object({
    shown: z
      .string(STALE_FORM)
      .regex(/^(?:[A-Z]{4}(?:,[A-Z]{4})*)?$/u, STALE_FORM)
      .transform((codes) => codes.split(",").filter(Boolean)),
  })
  .catchall(z.unknown())
  .transform(({ shown: before, ...ticks }) => ({
    airports: Object.keys(ticks).flatMap((name) => AT.exec(name)?.[1] ?? []),
    shown: before,
  }));

const patrolDetails = {
  name: required("Give the patrol a name", NAME, "the patrol name"),
  per_shift: z
    .union(
      [z.literal(""), z.coerce.number().int().min(1).max(50)],
      "Give the rounds of a shift as a number from 1 to 50, or leave it empty"
    )
    .optional()
    .transform((given) => given || null),
  /** One point on each line, in walking order. */
  points: z
    .string("Write at least one point")
    .transform((text) =>
      text
        .split("\n")
        .map((line) => line.trim())
        .filter(Boolean)
    )
    .pipe(
      z
        .array(words("each point", NAME))
        .min(1, "Write at least one point")
        .max(POINTS, `A patrol has at most ${POINTS} points`)
    ),
};
export const newPatrolSchema = z.object({ airport, ...patrolDetails });
export const editPatrolSchema = z.object({
  ...patrolDetails,
  archived,
  revision,
});
