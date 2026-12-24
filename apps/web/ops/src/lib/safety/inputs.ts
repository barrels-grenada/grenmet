import { caseRiskBandSchema, caseRiskKindSchema } from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId } from "@/lib/once";

/** Browsers post a line break as two characters; the API counts one. */
const clean = z.string().transform((v) => v.replace(/\r\n?/gu, "\n").trim());

const limit = (max: number, what: string) =>
  z
    .string()
    .max(
      max,
      `${what} is too long: use up to ${max.toLocaleString("en-GB")} characters.`
    );

const needed = (max: number, what: string, ask: string) =>
  clean.pipe(limit(max, what).min(1, ask));

/** An empty field clears the value. */
const optional = (max: number, what: string) =>
  clean
    .pipe(limit(max, what))
    .optional()
    .transform((v) => v || null);

const ID = z
  .string()
  .regex(/^[A-Za-z0-9_-]{1,100}$/u, "Reload the page and try again.");
const PERSON = z.uuid("Choose the person responsible.");

/** A `datetime-local` value read as Grenada time (UTC-4 all year); empty is unknown. */
const localTime = z
  .string()
  .regex(/^(?:\d{4}-\d{2}-\d{2}T\d{2}:\d{2})?$/u, "Give the date and the time.")
  .optional()
  .transform((v) => (v ? `${v}:00-04:00` : null))
  .refine(
    (v) => v === null || Number.isFinite(Date.parse(v)),
    "That date does not exist."
  )
  .transform((v) => (v ? new Date(v).toISOString() : null));

const dueDate = z.iso.date("Give the date by which it must be done.");

const seen = z.string().min(1).max(60);

const details = {
  title: needed(200, "The title", "Give the issue a short title."),
  description: optional(20_000, "The description"),
  location: optional(200, "The place"),
  occurred: localTime,
};

export const newIssueSchema = z.object({
  ...details,
  programme: z.string().regex(/^[a-z-]{1,40}$/u, "Choose a programme."),
  incident: z.union([z.literal(""), ID]).optional(),
  request: requestId,
});

export const detailsSchema = z.object({ ...details, seen });

export const stageSchema = z.object({
  seen,
  to: z.enum(["assessing", "investigating", "actions", "monitoring"]),
});

export const closeSchema = z
  .object({
    no_risk: z.literal("yes").optional(),
    reason: optional(1000, "The reason"),
    seen,
  })
  .refine((v) => !v.no_risk || v.reason, "Say why there is no risk.");

export const reopenSchema = z.object({
  reason: needed(1000, "The reason", "Say why the issue is opened again."),
  seen,
});

export const riskSchema = z.object({
  // The version of the grid that was shown; empty is the example grid.
  grid: z
    .string()
    .max(40)
    .transform((v) => v || null)
    .optional(),
  kind: caseRiskKindSchema,
  rationale: optional(10_000, "The explanation"),
  request: requestId,
  risk: z
    .string({ error: "Choose a square on the grid." })
    .regex(
      // The square and the level the person saw on it.
      /^[1-9][A-Z]\.(?:acceptable|tolerable|intolerable)$/u,
      "Choose a square on the grid."
    )
    .transform((v) => ({
      band: caseRiskBandSchema.parse(v.slice(3)),
      likelihood: Number(v.slice(0, 1)),
      severity: v.slice(1, 2),
    })),
  seen,
});

export const acceptSchema = z.object({
  assessment: ID,
  note: needed(1000, "The reason", "Say why this risk is accepted."),
  seen,
});

export const happenedSchema = z.object({
  seen,
  unsafe_acts: optional(10_000, "The part on unsafe acts"),
  unsafe_conditions: optional(10_000, "The part on unsafe conditions"),
  what_happened: optional(10_000, "The part on what happened"),
});

const WHYS = [1, 2, 3, 4, 5] as const;

/** Five pairs of fields; an empty pair is left out, an answer needs its question. */
export const whysSchema = z
  .looseObject({ root_cause: optional(10_000, "The root cause"), seen })
  .transform((form, ctx) => {
    const steps: { answer: string; question: string }[] = [];
    for (const n of WHYS) {
      const question = clean.safeParse(form[`why${n}`] ?? "").data ?? "";
      const answer = clean.safeParse(form[`answer${n}`] ?? "").data ?? "";
      if (!(question || answer)) continue;
      let problem = "";
      if (!question) problem = `Write question ${n}, or remove its answer.`;
      else if (question.length > 500)
        problem = `Question ${n} is too long: use up to 500 characters.`;
      else if (answer.length > 2000)
        problem = `Answer ${n} is too long: use up to 2,000 characters.`;
      if (problem) {
        ctx.addIssue({ code: "custom", message: problem });
        return z.NEVER;
      }
      steps.push({ answer, question });
    }
    return { root_cause: form.root_cause, seen: form.seen, why_steps: steps };
  });

const FACTOR = /^factor_(cfa_[0-9a-f]{16})$/u;

/** Each ticked box is a field of its own, `factor_<id>`. */
export const factorsSchema = z.looseObject({ seen }).transform((form) => ({
  factors: Object.keys(form).flatMap((name) => FACTOR.exec(name)?.[1] ?? []),
  seen: form.seen,
}));

export const seenSchema = z.object({ seen });

export const returnSchema = z.object({
  reason: needed(1000, "The reason", "Say what must change."),
  seen,
});

export const waiveSchema = z.object({
  reason: needed(1000, "The reason", "Say why no investigation is needed."),
  seen,
});

const action = {
  description: optional(10_000, "The description"),
  due: dueDate,
  owner: PERSON,
  title: needed(200, "The action", "Say what must be done."),
};

export const newActionSchema = z.object({ ...action, request: requestId });

export const editActionSchema = z.object({ ...action, action: ID, seen });

export const progressSchema = z.object({
  action: ID,
  note: optional(2000, "The note"),
  seen,
  next: z.enum(["save", "done"]).default("save"),
});

export const actionStatusSchema = z.object({
  action: ID,
  seen,
  status: z.enum(["open", "verified"]),
});
