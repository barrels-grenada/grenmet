import type { Answer } from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";

const LONGEST = 2000;
const TOO_LONG = `Keep it to ${LONGEST} characters`;
const request = requestId.unwrap();
const words = (missing: string) =>
  z.string(missing).trim().min(1, missing).max(LONGEST, TOO_LONG);
const optionalWords = z
  .string()
  .trim()
  .max(LONGEST, TOO_LONG)
  .optional()
  .transform((given) => given || undefined);

/** The names of the fields of one point on the check form. */
export const ANSWER_FIELD = "answer.";
export const REMARK_FIELD = "remark.";
/** Its words, so that a refusal can say which point has no answer. */
export const LABEL_FIELD = "label.";
const NAMED = 3;

const answer = z.enum(["ok", "fault", "not_applicable"]);

function answersOf(form: Record<string, unknown>) {
  const answers: Answer[] = [];
  const missing: string[] = [];
  for (const [field, remark] of Object.entries(form)) {
    if (!field.startsWith(REMARK_FIELD)) continue;
    const key = field.slice(REMARK_FIELD.length);
    const given = answer.safeParse(form[`${ANSWER_FIELD}${key}`]);
    if (!given.success) {
      missing.push(String(form[`${LABEL_FIELD}${key}`] ?? key).slice(0, 160));
      continue;
    }
    const said = typeof remark === "string" ? remark.trim() : "";
    // A remark written before the answer went back to OK is about nothing.
    const about = said && given.data !== "ok" ? { remark: said } : {};
    answers.push({ answer: given.data, key, ...about });
  }
  return { answers, missing };
}

function answerFirst(missing: string[]): string {
  if (missing.length === 0) return STALE_FORM;
  const more = missing.length - NAMED;
  const names = missing.slice(0, NAMED).join("; ");
  return `Not answered yet: ${names}${more > 0 ? ` and ${more} more` : ""}. Answer every point, then save the check.`;
}

const ODOMETER = "Write the odometer as a whole number of kilometres";

export const checkSchema = z
  .looseObject({
    list_version: z.coerce.number(STALE_FORM).int().positive(),
    note: optionalWords,
    odometer_corrected: z
      .literal("on")
      .optional()
      .transform((ticked) => ticked === "on"),
    odometer_km: z
      .union(
        [
          z.literal(""),
          z
            .string()
            .trim()
            .regex(/^\d{1,9}$/u, ODOMETER),
        ],
        {
          error: ODOMETER,
        }
      )
      .optional()
      .transform((given) => (given ? Number(given) : undefined)),
    /** Empty for a vehicle that was never released. */
    release_id: z
      .union([z.literal(""), z.uuid()], { error: STALE_FORM })
      .transform((given) => given || null),
    request,
  })
  .transform((form, context) => {
    const { answers, missing } = answersOf(form);
    if (missing.length > 0 || answers.length === 0) {
      context.addIssue({
        code: "custom",
        message: answerFirst(missing),
      });
      return z.NEVER;
    }
    const { list_version, note, odometer_corrected, odometer_km } = form;
    return {
      answers,
      list_version,
      note,
      odometer_corrected,
      odometer_km,
      release_id: form.release_id,
      request: form.request,
    };
  });

export const blockSchema = z.object({
  reason: words("Say why nobody may drive it"),
  request,
});

export const releaseSchema = z.object({
  /** The block that was shown; a newer one must be read first. */
  block_id: z.uuid(STALE_FORM),
  request,
});

export const faultSchema = z.object({
  note: words("Say what is wrong"),
  request,
  safety: z
    .enum(["yes", "no"], "Choose whether it is still safe to drive")
    .transform((safe) => safe === "no"),
});

const fault = z.uuid(STALE_FORM);

export const repairSchema = z.object({
  fault,
  note: words("Say what was repaired"),
});

export const orderSchema = z.object({ fault });

export const retireSchema = z.object({
  reason: words("Say why it is retired"),
});

export const required = (missing: string, most: number) =>
  z
    .string(missing)
    .trim()
    .min(1, missing)
    .max(most, `Keep it to ${most} characters`);
export const orNull = (most: number, name = "it") =>
  z
    .string()
    .trim()
    .max(most, `Keep ${name} to ${most} characters`)
    .optional()
    .transform((given) => given || null);
const day = z
  .union([z.literal(""), z.iso.date()], { error: "Choose a date" })
  .optional()
  .transform((given) => given || null);

const details = {
  asset_code: orNull(100),
  home_place: required("Say where the vehicle belongs", 160),
  insurance_until: day,
  licence_until: day,
  name: required("Give the vehicle a name", 160),
  registration: orNull(80),
  service_due_on: day,
};

export const newVehicleSchema = z.object({
  ...details,
  kind: z.enum(
    [
      "bus",
      "car",
      "fire_vehicle",
      "motorcycle",
      "other",
      "tractor",
      "trailer",
      "truck",
      "van",
    ],
    "Choose the kind of vehicle"
  ),
  number: required("Give the vehicle its number", 40),
});

/** Beside each field: what the page showed, so only a change is sent. */
export const SHOWN_FIELD = "shown.";

/** The fields of a form that differ from what the page showed, and what it showed. */
export function changesOf<T extends Record<string, z.ZodType>>(details: T) {
  return z.looseObject(details).transform((form, context) => {
    const now: Record<string, unknown> = form;
    const changed = Object.entries(details).flatMap(([field, schema]) => {
      const shown = schema.safeParse(now[`${SHOWN_FIELD}${field}`]).data;
      return now[field] === (shown ?? null)
        ? []
        : [{ field, shown: shown ?? null }];
    });
    if (changed.length === 0) {
      context.addIssue({ code: "custom", message: "Nothing was changed yet." });
      return z.NEVER;
    }
    type Some = { [Field in keyof T]?: z.output<T[Field]> };
    return {
      changes: Object.fromEntries(
        changed.map(({ field }) => [field, now[field]])
      ) as Some,
      seen: Object.fromEntries(
        changed.map((one) => [one.field, one.shown])
      ) as Some,
    };
  });
}

export const changeSchema = changesOf(details);
