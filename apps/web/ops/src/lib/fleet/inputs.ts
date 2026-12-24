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

/** The names of the two fields of one point on the check form. */
export const ANSWER_FIELD = "answer.";
export const REMARK_FIELD = "remark.";

const answer = z.enum(["ok", "fault", "not_applicable"]);

function answersOf(form: Record<string, unknown>): Answer[] | null {
  const answers: Answer[] = [];
  for (const [field, remark] of Object.entries(form)) {
    if (!field.startsWith(REMARK_FIELD)) continue;
    const key = field.slice(REMARK_FIELD.length);
    const given = answer.safeParse(form[`${ANSWER_FIELD}${key}`]);
    if (!given.success) return null;
    const said = typeof remark === "string" ? remark.trim() : "";
    // A remark written before the answer went back to OK is about nothing.
    const about = said && given.data !== "ok" ? { remark: said } : {};
    answers.push({ answer: given.data, key, ...about });
  }
  return answers;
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
    const answers = answersOf(form);
    if (!answers || answers.length === 0) {
      context.addIssue({
        code: "custom",
        message: "Answer every point before you save the check.",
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
