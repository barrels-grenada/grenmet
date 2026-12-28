import type { Criterion } from "@barrelsgd/api-client";
import { z } from "zod";
import { NEW_PART } from "@/lib/inspections/drafts";
import { faultOf } from "@/lib/inspections/words";
import { requestId, STALE_FORM } from "@/lib/once";

/** What the forms of the checklists and the plans send (#1881). */

const request = requestId.unwrap();
const key = z.string(STALE_FORM).regex(/^[a-z0-9_-]{1,40}$/u, STALE_FORM);
const seen = z.string(STALE_FORM).min(1, STALE_FORM).max(40, STALE_FORM);
const words = (most: number, empty: string) =>
  z
    .string(empty)
    .trim()
    .min(1, empty)
    .max(most, `Keep it to ${most} characters`);
const maybe = (most: number) =>
  z
    .string()
    .trim()
    .max(most, `Keep it to ${most} characters`)
    .optional()
    .transform((given) => given || undefined);
const ticked = z
  .literal("on")
  .optional()
  .transform((given) => given === "on");
const count = z.coerce.number(STALE_FORM).int().min(1);

const NOT_A_NUMBER = "Write a number, with a point for decimals.";
const limit = maybe(20).transform((given, context) => {
  if (given === undefined) return null;
  const number = Number(given);
  if (Number.isFinite(number) && Math.abs(number) <= 1e12) return number;
  context.addIssue({ code: "custom", message: NOT_A_NUMBER });
  return z.NEVER;
});

/** One answer on each line; empty lines do not count. */
const lines = z
  .string()
  .max(4000)
  .optional()
  .transform((given) =>
    (given ?? "")
      .split("\n")
      .map((line) => line.trim())
      .filter(Boolean)
  )
  .pipe(z.array(z.string().max(80, "Keep each answer to 80 characters")));

const CHOICES_MOST = 30;

const pointFields = {
  allow_not_applicable: ticked,
  choices_fault: lines,
  choices_fine: lines,
  fault_label: maybe(200),
  guidance: maybe(4000),
  key: key.optional(),
  kind: z.enum(
    ["pass_fail", "number", "text", "choice"],
    "Choose how it is answered"
  ),
  label: words(200, "Say what is checked"),
  max_value: limit,
  min_value: limit,
  new_section: maybe(200),
  request,
  require_note: z.enum(["never", "on_fail", "always"], STALE_FORM),
  require_photo: z.enum(["never", "on_fail", "always"], STALE_FORM),
  required: ticked,
  section: z
    .string("Choose the part")
    .regex(/^(?:\+new|[a-z0-9_-]{1,40})$/u, "Choose the part"),
  seen: seen.optional(),
  severity: z
    .union([z.literal(""), z.enum(["low", "medium", "high", "critical"])])
    .optional()
    .transform((given) => given || null),
  unit: maybe(20),
};

type Fields = z.output<z.ZodObject<typeof pointFields>>;

/** What stops this point, in words for the person, or null. */
function pointProblem(given: Fields): string | null {
  if (given.section === NEW_PART && !given.new_section) {
    return "Give the new part a name";
  }
  if (
    given.kind === "number" &&
    given.min_value !== null &&
    given.max_value !== null &&
    given.min_value > given.max_value
  ) {
    return "The lowest number is above the highest";
  }
  if (given.kind !== "choice") return null;
  const all = [...given.choices_fine, ...given.choices_fault];
  if (all.length < 2) return "Give at least two answers to choose from";
  if (all.length > CHOICES_MOST) return `Give at most ${CHOICES_MOST} answers`;
  return new Set(all).size === all.length ? null : "An answer is there twice";
}

/** Only what belongs to its kind goes along: the form can hold more. */
function pointOf(given: Fields): Omit<Criterion, "key"> {
  const number = given.kind === "number";
  const choices = [
    ...given.choices_fine.map((value) => ({ fails: false, value })),
    ...given.choices_fault.map((value) => ({ fails: true, value })),
  ];
  const faults =
    given.kind === "pass_fail" ||
    (number && (given.min_value !== null || given.max_value !== null)) ||
    (given.kind === "choice" && given.choices_fault.length > 0);
  return {
    allow_not_applicable: given.allow_not_applicable,
    choices: given.kind === "choice" ? choices : [],
    fault_label: faults ? (given.fault_label ?? faultOf(given.label)) : null,
    guidance: given.guidance ?? "",
    kind: given.kind,
    label: given.label,
    max_value: number ? given.max_value : null,
    min_value: number ? given.min_value : null,
    require_note: given.require_note,
    require_photo: given.require_photo,
    required: given.required,
    severity: faults ? given.severity : null,
    unit: number ? (given.unit ?? null) : null,
  };
}

export const CHECKLIST_STEPS = {
  describe: z.object({
    description: maybe(4000),
    name: words(120, "Give the checklist a name"),
    request,
    seen,
  }),
  move: z.object({
    key,
    /** The neighbour that it goes past. */
    past: key,
    request,
    to: z.enum(["down", "up"], STALE_FORM),
    what: z.enum(["part", "point"], STALE_FORM),
  }),
  part: z.object({
    key,
    request,
    seen,
    title: words(200, "Give the part a name"),
  }),
  point: z.object(pointFields).transform((given, context) => {
    const problem = pointProblem(given);
    if (problem) {
      context.addIssue({ code: "custom", message: problem });
      return z.NEVER;
    }
    return {
      key: given.key,
      new_section: given.new_section,
      point: pointOf(given),
      request: given.request,
      section: given.section,
      seen: given.seen,
    };
  }),
  publish: z.object({
    approved: z.literal(
      "on",
      "Tick that the checklist is approved, once it is"
    ),
    request,
    revision: count,
    version: count,
  }),
  remove: z.object({ key, request, seen }),
};
export type ChecklistStep = keyof typeof CHECKLIST_STEPS;
export type ChecklistInput<S extends ChecklistStep> = z.output<
  (typeof CHECKLIST_STEPS)[S]
>;

export function isChecklistStep(step: string): step is ChecklistStep {
  return Object.hasOwn(CHECKLIST_STEPS, step);
}

/** A ready draft, or an own checklist with its first point. */
export const newChecklistSchema = z.discriminatedUnion(
  "starter",
  [
    z.object({
      request,
      starter: z.enum(["apron", "airfield", "runway"]),
    }),
    z.object({
      label: words(200, "Say what is checked first"),
      name: words(120, "Give the checklist a name"),
      part: words(200, "Give the first part a name"),
      request,
      starter: z.literal("own"),
    }),
  ],
  "Choose a draft"
);
export type NewChecklist = z.output<typeof newChecklistSchema>;

/** FastAPI's 14 days (`schedule.MAX_CLOSE_MINUTES`). */
const LONGEST = 14 * 24 * 60;
export const TIMES_MOST = 12;
export const DAYS = [
  "Monday",
  "Tuesday",
  "Wednesday",
  "Thursday",
  "Friday",
  "Saturday",
  "Sunday",
] as const;

const minutes = (least: number) =>
  z.coerce
    .number("Write the minutes as a number")
    .int("Write whole minutes")
    .min(least, `Give at least ${least} minutes`)
    .max(LONGEST, "Give at most 14 days");
const TIME = /^(?:[01]\d|2[0-3]):[0-5]\d$/u;

/** Loose: the times and the ticked days are read by `planOf`. */
const planFields = z.looseObject({
  /** Not there when the list could not be read: then nobody is changed. */
  assignee: z
    .union([z.literal(""), z.uuid()], STALE_FORM)
    .optional()
    .transform((given) => (given === "" ? null : given)),
  close_minutes: minutes(1),
  frequency: z.enum(["daily", "weekly", "monthly"], "Choose how often"),
  grace_minutes: minutes(0),
  location: maybe(200),
  month_day: z
    .union(
      [z.literal(""), z.coerce.number().int().min(1).max(31)],
      "Choose a day from 1 to 31"
    )
    .optional()
    .transform((given) => given || null),
  name: maybe(120),
  request,
});

/** The times and days of the form as FastAPI takes them. */
function planOf(given: z.output<typeof planFields>, context: z.RefinementCtx) {
  const sent = Array.from(
    { length: TIMES_MOST },
    (_, i) => given[`time_${i}`]
  ).filter(Boolean);
  const times = [...new Set(sent)]
    .filter((time): time is string => typeof time === "string")
    .sort();
  const weekdays =
    given.frequency === "weekly"
      ? DAYS.flatMap((_, day) => (given[`day_${day}`] === "on" ? [day] : []))
      : [];
  const month_day = given.frequency === "monthly" ? given.month_day : null;
  const stop = (message: string) => {
    context.addIssue({ code: "custom", message });
    return z.NEVER;
  };
  if (times.length === 0) return stop("Give at least one time");
  if (!times.every((time) => TIME.test(time))) return stop("Choose a time");
  if (given.frequency === "weekly" && weekdays.length === 0) {
    return stop("Choose the days of the week");
  }
  if (given.frequency === "monthly" && month_day === null) {
    return stop("Choose the day of the month");
  }
  if (given.close_minutes < given.grace_minutes) {
    return stop("A round is late first and missed after that");
  }
  return {
    assignee_user_id: given.assignee,
    close_minutes: given.close_minutes,
    frequency: given.frequency,
    grace_minutes: given.grace_minutes,
    location: given.location ?? null,
    month_day,
    name: given.name,
    times,
    weekdays,
  };
}

export const newPlanSchema = planFields
  .extend({
    template_id: z
      .string("Choose a checklist")
      .regex(/^[a-z]{3}_[0-9a-f]{16}$/u, "Choose a checklist"),
  })
  .transform((given, context) => ({
    plan: planOf(given, context),
    request: given.request,
    template_id: given.template_id,
  }));
export type NewPlan = z.output<typeof newPlanSchema>;

const planStateKey = z
  .string(STALE_FORM)
  .min(1, STALE_FORM)
  .max(64, STALE_FORM);

export const PLAN_STEPS = {
  change: planFields
    .extend({ name: words(120, "Give the plan a name"), seen: planStateKey })
    .transform((given, context) => ({
      body: planOf(given, context),
      seen: given.seen,
    })),
  pause: z
    .object({ request, seen: planStateKey })
    .transform(({ seen }) => ({ body: { active: false }, seen })),
  resume: z
    .object({ request, seen: planStateKey })
    .transform(({ seen }) => ({ body: { active: true }, seen })),
};
export type PlanStep = keyof typeof PLAN_STEPS;
export type PlanChange = z.output<(typeof PLAN_STEPS)[PlanStep]>;

export function isPlanStep(step: string): step is PlanStep {
  return Object.hasOwn(PLAN_STEPS, step);
}
