import type {
  AnswerPublic,
  AnswerResult,
  AnswerSend,
  Criterion,
  InspectionDetail,
  Severity,
} from "@barrelsgd/api-client";
import { z } from "zod";
import { requestId, STALE_FORM } from "@/lib/once";
import { PHOTOS_MOST } from "@/lib/photo-rules";

/** `answer` of a form: a judgement, `value` (a number or text) or `choice:<words>`. */
export const VALUE = "value";
export const CHOICE = "choice:";

const LEVELS = ["low", "medium", "high", "critical"] as const;

export function isBelow(one: Severity, other: Severity): boolean {
  return LEVELS.indexOf(one) < LEVELS.indexOf(other);
}

/**
 * Whether this answer is a fault, by the rule FastAPI judges it with. The page
 * uses it to ask for the details of a fault, the server to leave them out.
 */
export function fails(
  criterion: Criterion,
  { answer, value }: { answer: string; value?: string | undefined }
): boolean {
  if (criterion.kind === "pass_fail") return answer === "fail";
  if (criterion.kind === "choice") {
    return (criterion.choices ?? []).some(
      (choice) => choice.fails && answer === `${CHOICE}${choice.value}`
    );
  }
  if (criterion.kind !== "number" || answer !== VALUE || !value?.trim()) {
    return false;
  }
  const { max_value: max, min_value: min } = criterion;
  const number = Number(value);
  return (min != null && number < min) || (max != null && number > max);
}

const words = (most: number) =>
  z
    .string()
    .trim()
    .max(most, `Keep it to ${most} characters`)
    .optional()
    .transform((given) => given || undefined);

/** Keys of answers that a page showed, as JSON: one field for all of them. */
export const shownKeys = (most: number) =>
  z
    .string(STALE_FORM)
    .transform((sent, context) => {
      try {
        return JSON.parse(sent) as unknown;
      } catch {
        context.addIssue({ code: "custom", message: STALE_FORM });
        return z.NEVER;
      }
    })
    .pipe(z.array(z.string().min(1).max(100), STALE_FORM).max(most));

/** " by Ann", but not of what this person may not read: a team can be small. */
export function byWhom(
  answer: Pick<AnswerPublic, "answered_by" | "answered_by_name">,
  viewer: Viewer
): string {
  return answer.answered_by_name && mayDecide(answer, viewer)
    ? ` by ${answer.answered_by_name}`
    : "";
}

/** The most faults FastAPI takes with one answer; the rest go with the next. */
const FAULTS_MOST = 100;

export const answerSchema = z.object({
  answer: z.string("Choose an answer").min(1, "Choose an answer").max(90),
  /** When the person answered, by the clock of their device put right. */
  at: z.iso.datetime(STALE_FORM).optional(),
  criterion: z.string(STALE_FORM).regex(/^[a-z0-9_-]{1,40}$/u, STALE_FORM),
  immediate_action: words(4000),
  known_finding_id: words(40),
  location: words(200),
  note: words(4000),
  /** The ids of the photos, with commas between them. */
  photo_ids: z
    .string()
    .optional()
    .transform((sent) => (sent ? sent.split(",") : []))
    .pipe(z.array(z.uuid(STALE_FORM)).max(PHOTOS_MOST, STALE_FORM)),
  raise_now: z
    .literal("on")
    .optional()
    .transform((ticked) => ticked === "on"),
  request: requestId,
  /** The key of the answer the page showed at this point; empty for none. */
  seen: z.string(STALE_FORM).max(100, STALE_FORM),
  /** The faults behind that answer, which this one decides about. */
  seen_faults: shownKeys(FAULTS_MOST).optional(),
  // Without scripts the empty choice always goes along.
  severity: z
    .union([z.literal(""), z.enum(LEVELS)], STALE_FORM)
    .optional()
    .transform((given) => given || undefined),
  severity_reason: words(2000),
  value: words(4000),
});
export type AnswerForm = z.output<typeof answerSchema>;

/** Also the notice for a browser without scripts, which gets no other words. */
export const FAULT_LEVEL =
  "This is a fault. Say how serious it is and where, then save it again.";

const UNJUDGED = new Set(["not_applicable", "not_checked"]);

/** What stops this answer, in words for the person, or null. */
export function answerProblem(
  criterion: Criterion,
  form: AnswerForm
): string | null {
  if (UNJUDGED.has(form.answer)) {
    return form.note ? null : "Write in the note why.";
  }
  if (form.answer === VALUE) {
    if (!form.value) return "Fill in the answer.";
    if (criterion.kind === "number" && !Number.isFinite(Number(form.value))) {
      return "Write a number, with a point for decimals.";
    }
  }
  if (!fails(criterion, form)) return null;
  // Without scripts the button "Fault" sends the form at once.
  if (!form.severity) return FAULT_LEVEL;
  return criterion.severity &&
    isBelow(form.severity, criterion.severity) &&
    !form.severity_reason
    ? "Say why the level is lower than the checklist's."
    : null;
}

function given(criterion: Criterion, form: AnswerForm) {
  if (form.answer.startsWith(CHOICE)) {
    return { choice: form.answer.slice(CHOICE.length) };
  }
  if (form.answer !== VALUE) return { result: form.answer as AnswerResult };
  return criterion.kind === "number"
    ? { number: Number(form.value) }
    : { text: form.value };
}

/** The answer as FastAPI takes it, without its key and time. */
export function answerBody(
  criterion: Criterion,
  form: AnswerForm
): Omit<AnswerSend, "client_key" | "client_time"> {
  const fault = {
    immediate_action: form.immediate_action,
    known_finding_id: form.known_finding_id,
    location: form.location,
    raise_now: form.raise_now,
    severity: form.severity,
    severity_reason: form.severity_reason,
  };
  return {
    criterion_key: criterion.key,
    note: form.note,
    photo_ids: form.photo_ids,
    ...given(criterion, form),
    // FastAPI refuses these with an answer that is not a fault.
    ...(fails(criterion, form) ? fault : {}),
  };
}

/** What a page shows of an answer. */
export type Shown = Pick<
  AnswerPublic,
  | "choice"
  | "immediate_action"
  | "known_finding_id"
  | "location"
  | "note"
  | "number"
  | "photo_ids"
  | "raise_now"
  | "result"
  | "severity"
  | "severity_reason"
  | "text"
>;

/** The answer that stands at a point, with whose it is and the key it went under. */
export type Standing = Shown &
  Partial<Pick<AnswerPublic, "answered_by" | "client_key">>;

/** The faults that lost to another answer, and that nobody who saw them answered. */
export function undecided(
  inspection: Pick<InspectionDetail, "replaced_answers">,
  criterion: string
): AnswerPublic[] {
  return inspection.replaced_answers.filter(
    (one) => one.needs_decision && one.criterion_key === criterion
  );
}

/** A fault that another answer replaced, and the answer of who saw it and decided. */
export interface Settled {
  /** Missing in an inspection from before anybody had to decide. */
  by: AnswerPublic | undefined;
  fault: AnswerPublic;
}

/**
 * What became of each fault that no longer counts at a point, for the record. A
 * person who only changed their own report is left out: the newer one says it.
 */
export function settled(
  inspection: Pick<InspectionDetail, "answers" | "replaced_answers" | "status">,
  criterion: string
): Settled[] {
  const said = [...inspection.answers, ...inspection.replaced_answers]
    .filter((one) => one.criterion_key === criterion)
    .sort((a, b) => a.received_at.localeCompare(b.received_at));
  return inspection.replaced_answers
    .filter((one) => one.criterion_key === criterion && one.result === "fail")
    .map((fault) => ({
      by: said.find(
        (one) =>
          one.seen_key === fault.client_key ||
          one.seen_faults?.includes(fault.client_key)
      ),
      fault,
    }))
    .filter(({ by, fault }) =>
      by
        ? by.result !== "fail" || by.answered_by !== fault.answered_by
        : inspection.status === "finished"
    );
}

/** Who looks at the page, and whether what others reported is hidden from them. */
export interface Viewer {
  id: string | undefined;
  withheld: boolean;
}

/** FastAPI lets nobody decide about a fault of which they cannot read the words. */
export function mayDecide(
  fault: Pick<Standing, "answered_by">,
  { id, withheld }: Viewer
): boolean {
  return !withheld || (id !== undefined && fault.answered_by === id);
}

/** The keys of the faults that an answer of this person decides about. */
export function decidedKeys(faults: AnswerPublic[], viewer: Viewer): string[] {
  return faults
    .filter((fault) => mayDecide(fault, viewer))
    .slice(0, FAULTS_MOST)
    .map((fault) => fault.client_key);
}

/** The same answer as the page shows it, once it is saved. */
export function answerShown(criterion: Criterion, form: AnswerForm): Shown {
  const body = answerBody(criterion, form);
  const judged = fails(criterion, form) ? "fail" : "pass";
  return {
    choice: body.choice ?? null,
    immediate_action: body.immediate_action ?? null,
    known_finding_id: body.known_finding_id ?? null,
    location: body.location ?? null,
    note: body.note ?? null,
    number: body.number ?? null,
    photo_ids: form.photo_ids,
    raise_now: body.raise_now ?? false,
    result: body.result ?? judged,
    severity: body.severity ?? null,
    severity_reason: body.severity_reason ?? null,
    text: body.text ?? null,
  };
}

/** The `answer` a form would have to send to say the same again. */
export function answerOf(shown: Shown): string {
  if (shown.choice !== null) return `${CHOICE}${shown.choice}`;
  return shown.number !== null || shown.text !== null ? VALUE : shown.result;
}

/** Whether the checklist wants a note or a photo with a judged answer. */
export function isAsked(
  when: Criterion["require_note"],
  fault: boolean
): boolean {
  return when === "always" || (when === "on_fail" && fault);
}

export type Needs = "answer" | "decision" | "note" | "photo";

interface Need {
  criterion: Criterion;
  needs: Needs;
}

/** What each point still needs before FastAPI lets the inspection be finished. */
export function stillNeeded(
  criteria: Criterion[],
  answers: Pick<
    AnswerPublic,
    "criterion_key" | "note" | "photo_ids" | "result"
  >[],
  /** Whether a fault at this point waits for somebody to decide. */
  waits: (criterion: string) => boolean = () => false
): Need[] {
  const given = new Map(answers.map((a) => [a.criterion_key, a]));
  return criteria.flatMap((criterion): Need[] => {
    const answer = given.get(criterion.key);
    if (!answer) {
      return criterion.required === false
        ? []
        : [{ criterion, needs: "answer" }];
    }
    const decide = waits(criterion.key)
      ? [{ criterion, needs: "decision" as const }]
      : [];
    if (UNJUDGED.has(answer.result)) return decide;
    const fault = answer.result === "fail";
    const photo =
      isAsked(criterion.require_photo, fault) && !answer.photo_ids.length;
    const note = isAsked(criterion.require_note, fault) && !answer.note;
    return [
      ...decide,
      ...(photo ? [{ criterion, needs: "photo" as const }] : []),
      ...(note ? [{ criterion, needs: "note" as const }] : []),
    ];
  });
}
