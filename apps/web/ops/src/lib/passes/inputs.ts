import { z } from "zod";
import { orNull, required } from "@/lib/fleet/inputs";
import { requestId, STALE_FORM } from "@/lib/once";

const REASON = 500;
const version = z.coerce.number(STALE_FORM).int().positive();
const day = z.iso.date("Choose a date");
const months = z.coerce
  .number("Give the number of months")
  .int("Give whole months")
  .min(1, "Give at least one month")
  .max(120, "Give at most 120 months");

const application = z.object({
  action: z.enum(
    ["new", "renewal", "replacement", "change_details", "other"],
    "Choose what you need"
  ),
  agreed: z
    .literal("on", "Read the conditions and tick that you agree")
    .transform(() => true as const),
  applicant_name: required("Give your name", 160),
  company: required("Give your company", 160),
  conditions_version: z.string(STALE_FORM).min(1, STALE_FORM).max(80),
  level_code: required("Choose where you need to go", 40),
  note: orNull(REASON),
  phone: required("Give a phone number", 30),
  previous_id: z
    .union([z.literal(""), z.uuid()], { error: STALE_FORM })
    .optional()
    .transform((given) => given || null),
});

const hasNote = (form: z.output<typeof application>) =>
  form.action !== "other" || Boolean(form.note);
const noteError = { message: "Say in the note what you need" };

const request = requestId.unwrap();

export const applySchema = application
  .extend({ request })
  .refine(hasNote, noteError);
export const correctSchema = application
  .extend({ version })
  .refine(hasNote, noteError);

export const approveSchema = z.object({
  allow_second: z
    .literal("on")
    .optional()
    .transform((ticked) => ticked === "on"),
  last_day: day,
  version,
});

export const reviewSchema = z.object({
  reason: required("Give the reason", REASON),
  version,
});

export const reasonSchema = z.object({
  reason: required("Say what happened", REASON),
});

/** A step without anything to fill in. */
export const nothingSchema = z.object({});

const number = z
  .string("Give the number on the card")
  .trim()
  .min(1, "Give the number on the card")
  .max(40, "Keep it to 40 characters")
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9./-]*$/u,
    "A number has only letters, digits, dots, dashes and slashes"
  );

export const checkNumberSchema = z.object({ number });

export const issueSchema = z.object({ number, valid_from: day });

export const findSchema = z.object({
  q: required("Give a name, a company or a number", 160),
});

export const visitorSchema = z.object({
  company: required("Give the company", 160),
  escort: required("Say who stays with the visitor", 160),
  host: required("Say who the visitor comes to see", 160),
  hours: z.coerce
    .number("Choose how long the visit takes")
    .int()
    .min(1, "Choose how long the visit takes")
    .max(24),
  request,
  visitor: required("Give the name of the visitor", 160),
});

export const levelSchema = z.object({
  /** Empty for a new level: its code is then made from the name. */
  code: z.string().max(40).optional(),
  enabled: z
    .literal("on")
    .optional()
    .transform((ticked) => ticked === "on"),
  label: required("Give the level a name", 100),
  max_months: months,
  /** What the page showed of a level that exists. */
  "shown.enabled": z
    .enum(["on", ""])
    .optional()
    .transform((ticked) => ticked === "on"),
  "shown.label": z.string().optional(),
  "shown.max_months": z.coerce.number().int().optional().catch(undefined),
});

export const conditionsSchema = z.object({
  replaces: z
    .string(STALE_FORM)
    .max(80)
    .transform((given) => given || null),
  text: required("Write the conditions", 20_000),
});

const NOT_CODE = /[^a-z0-9]+/gu;
const EDGE = /^-+|-+$/gu;
const LETTER_FIRST = /^[a-z]/u;

/** A code for a new level: the letters and digits of its name. */
export function codeOf(label: string): string {
  const code = label
    .toLowerCase()
    .replaceAll(NOT_CODE, "-")
    .replaceAll(EDGE, "");
  if (!code) return "";
  return (LETTER_FIRST.test(code) ? code : `level-${code}`).slice(0, 40);
}
