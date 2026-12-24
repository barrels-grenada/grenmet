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
