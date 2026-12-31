import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";

const recordId = z.string(STALE_FORM).regex(/^[a-z]{3}_[0-9a-f]{16}$/u, {
  error: STALE_FORM,
});
const orNone = <T extends z.ZodType>(value: T) =>
  z
    .union([z.literal(""), value])
    .optional()
    .transform((given) => (given === "" ? undefined : given));

/** `plan_id` and `due_at` come together, for a planned round. */
export const startInspectionSchema = z.object({
  due_at: orNone(z.string().max(40)),
  location: z
    .string()
    .trim()
    .max(200, "Keep it to 200 characters")
    .optional()
    .transform((given) => given || undefined),
  plan_id: orNone(recordId),
  request: requestId.unwrap(),
  /** The checklist and the version that was shown, as one choice. */
  template: z
    .string("Choose a checklist")
    .regex(/^[a-z]{3}_[0-9a-f]{16}\.\d{1,6}$/u, "Choose a checklist")
    .transform((choice) => {
      const [id = "", version = ""] = choice.split(".");
      return { template_id: id, template_version: Number(version) };
    }),
});
export type StartInspection = z.output<typeof startInspectionSchema>;

export const finishInspectionSchema = z.object({
  /** The answers the signer saw, as JSON: one field for all of them. */
  answer_keys: z
    .string(STALE_FORM)
    .transform((sent, context) => {
      try {
        return JSON.parse(sent) as unknown;
      } catch {
        context.addIssue({ code: "custom", message: STALE_FORM });
        return z.NEVER;
      }
    })
    .pipe(z.array(z.string().min(1).max(100), STALE_FORM).max(3000)),
  signature_name: z
    .string("Type your name to sign")
    .trim()
    .min(1, "Type your name to sign")
    .max(120, "Keep it to 120 characters"),
});
export type FinishInspection = z.output<typeof finishInspectionSchema>;

export const correctionSchema = z.object({
  /** The point it is about; empty is the whole inspection. */
  criterion: orNone(z.string(STALE_FORM).max(100, STALE_FORM)),
  request: requestId.unwrap(),
  text: z
    .string("Write the correction first")
    // A plain form post ends its lines with two characters.
    .transform((text) => text.replace(/\r\n?/gu, "\n").trim())
    .pipe(
      z
        .string()
        .min(1, "Write the correction first")
        .max(2000, "Keep it to 2000 characters")
    ),
});
export type CorrectionInput = z.output<typeof correctionSchema>;
