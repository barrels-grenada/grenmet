import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";

/** The forms of the daily report, the actions and the projects (#1873). */

// Browsers post a line break as two characters; the API counts one.
const words = z.string().transform((v) => v.replace(/\r\n?/gu, "\n").trim());
const optionalWords = (max: number) =>
  words
    .pipe(z.string().max(max, `Keep it to ${max} characters`))
    .optional()
    .transform((v) => (v ? v : null));
const requiredWords = (max: number, message: string) =>
  words.pipe(
    z.string().min(1, message).max(max, `Keep it to ${max} characters`)
  );

const day = z.iso.date("Give the day");
const optionalDay = z
  .union([z.literal(""), day])
  .optional()
  .transform((v) => (v ? v : null));
const airport = z
  .union([z.literal(""), z.string().regex(/^[A-Z]{4}$/u, "Choose an airport")])
  .optional()
  .transform((v) => (v ? v : null));
const optionalPerson = z
  .union([z.literal(""), z.uuid("Choose a person")])
  .optional()
  .transform((v) => (v ? v : null));
/** What a form showed when it was opened; undefined when it did not say. */
const shown = z
  .string()
  .max(200)
  .transform((v) => v || null)
  .optional();
/** The action's `updated_at` as it was shown, sent back unchanged. */
const version = z.string(STALE_FORM).min(1, STALE_FORM).max(40);
/** Every form here is made with an id; without one a repeat would go in twice. */
const request = requestId.unwrap();
const OWN_MAX = 2000;

export const startReportSchema = z.object({ day, airport });

/** One form with two buttons, so what was typed is never left behind on a send. */
export const saveReportSchema = z.object({
  intent: z.enum(["save", "send"]),
  revision: z.coerce.number().int().min(1),
  // The gathered part as the sender read it, from the page and not from a later read.
  seen_key: z.string(STALE_FORM).min(1, STALE_FORM).max(200),
  staffing: optionalWords(OWN_MAX),
  equipment: optionalWords(OWN_MAX),
  works: optionalWords(OWN_MAX),
  remark: optionalWords(OWN_MAX),
  reason: optionalWords(500),
});
export type SaveReport = z.output<typeof saveReportSchema>;

export const newActionSchema = z.object({
  log_id: z.string().regex(/^[A-Za-z0-9_-]{1,100}$/u, "Choose a log"),
  text: requiredWords(2000, "Write what has to be done"),
  owner_id: optionalPerson,
  team: optionalWords(80),
  due_on: optionalDay,
  source_kind: z.string().max(60).optional(),
  source_id: z.string().max(100).optional(),
  request,
});
export type NewAction = z.output<typeof newActionSchema>;

export const changeActionSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("start"), version }),
  z.object({ change: z.literal("done"), version }),
  z.object({ change: z.literal("reopen"), version }),
  z.object({
    change: z.literal("drop"),
    version,
    reason: requiredWords(500, "Say why it will not be done"),
  }),
  z.object({
    change: z.literal("assign"),
    version,
    owner_id: optionalPerson,
    team: optionalWords(80),
    due_on: optionalDay,
    // What the form showed: only a field that differs is a change.
    was_owner_id: shown,
    was_team: shown,
    was_due_on: shown,
  }),
]);
export type ChangeAction = z.output<typeof changeActionSchema>;

export const newProjectSchema = z.object({
  name: requiredWords(120, "Give the project a name"),
  airport,
  request,
});

export type NewProject = z.output<typeof newProjectSchema>;

export const changeProjectSchema = z.discriminatedUnion("change", [
  z.object({ change: z.literal("archive") }),
  z.object({
    change: z.literal("note"),
    state: z.enum(["on_track", "at_risk", "delayed", "finished"]),
    percent: z.coerce
      .number("Give a number from 0 to 100")
      .int("Give a whole number")
      .min(0, "Give a number from 0 to 100")
      .max(100, "Give a number from 0 to 100"),
    next_step: requiredWords(500, "Write the next step"),
    risk: optionalWords(500),
    /** The note the form started from; empty when the project had none. */
    latest: z
      .string(STALE_FORM)
      .max(100)
      .transform((id) => id || null),
    request,
  }),
]);
export type ChangeProject = z.output<typeof changeProjectSchema>;
