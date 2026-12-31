import type { Criterion, PlanPublic } from "@barrelsgd/api-client";
import { canFail } from "@/lib/inspections/drafts";
import { DAYS } from "@/lib/inspections/setup-inputs";
import { DRAFT_NOTE } from "@/lib/inspections/starters";
import { KIND_WORDS, SEVERITY_WORDS } from "@/lib/inspections/words";

function limits({ max_value: max, min_value: min, unit }: Criterion): string {
  const tail = unit ? ` ${unit}` : "";
  if (min != null && max != null) return `from ${min} to ${max}${tail}`;
  if (min != null) return `at least ${min}${tail}`;
  if (max != null) return `at most ${max}${tail}`;
  return `no limits${tail ? `, in${tail}` : ""}`;
}

/** One line about a point: how it is answered and what a fault means. */
export function pointWords(point: Criterion): string {
  const kind = {
    choice: (point.choices ?? [])
      .map(({ fails, value }) => (fails ? `${value} (a fault)` : value))
      .join(", "),
    number: `A number, ${limits(point)}`,
    pass_fail: KIND_WORDS.pass_fail,
    text: KIND_WORDS.text,
  }[point.kind];
  const level = point.severity
    ? `Fault: ${SEVERITY_WORDS[point.severity].toLowerCase()}`
    : "No level for a fault yet";
  return [
    kind,
    canFail(point) ? level : null,
    point.required === false ? "may be left out" : null,
  ]
    .filter(Boolean)
    .join(". ");
}

/** A ready draft that nobody approved yet. */
export const isDrafted = (checklist: {
  description: string;
  published_version: number | null;
}) =>
  checklist.published_version === null &&
  checklist.description.includes(DRAFT_NOTE);

/** The description to show: once it is published, it is no draft any more. */
export function descriptionOf({
  description,
  published_version,
}: {
  description: string;
  published_version: number | null;
}): string {
  return published_version === null
    ? description
    : description.replace(DRAFT_NOTE, "").trim();
}

const listed = (items: string[]) => new Intl.ListFormat("en-GB").format(items);

/** When a plan asks for its round. Times are Grenada time. */
export function planWords(plan: PlanPublic): string {
  const day = {
    daily: "Every day",
    monthly: `Every month on day ${plan.month_day}`,
    weekly: `Every ${listed(plan.weekdays.map((d) => DAYS[d] ?? ""))}`,
  }[plan.frequency];
  return `${day} at ${listed(plan.times)}`;
}
