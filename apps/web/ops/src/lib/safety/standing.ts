import type {
  CaseActionPublic,
  CaseDetail,
  CaseRiskAssessmentPublic,
} from "@barrelsgd/api-client";
import type { Part } from "@/lib/safety/seen";
import { BANDS, day, latestRisk, stepName, when } from "@/lib/safety/words";

/** One thing the record says now, for a person whose save was refused. */
export interface Standing {
  label: string;
  text: string;
}

export const ACTION_STATES: Record<CaseActionPublic["status"], string> = {
  open: "Open",
  done: "Done, waiting to be checked",
  verified: "Done and checked",
};

const SAME = [{ label: "Now", text: "The same as what you entered." }];

type Entry = Standing & {
  /** What the person entered there; undefined when their form does not ask it. */
  typed?: unknown;
};

const rating = (risk?: CaseRiskAssessmentPublic) =>
  risk
    ? `${risk.index}, ${BANDS[risk.band].name.toLowerCase()}${risk.assessed_by_name ? `, by ${risk.assessed_by_name}` : ""}, ${when(risk.created_at)}`
    : "Not assessed";

function details(issue: CaseDetail, typed: Record<string, unknown>): Entry[] {
  const at = typed.occurred;
  return [
    { label: "Short title", text: issue.title, typed: typed.title },
    {
      label: "What was reported",
      text: issue.description ?? "",
      typed: typed.description,
    },
    { label: "Place", text: issue.location ?? "", typed: typed.location },
    {
      label: "Date and time",
      text: issue.occurred_at ? when(issue.occurred_at) : "",
      typed: typeof at === "string" ? when(at) : at,
    },
    { label: "Step", text: stepName(issue.status) },
  ];
}

function action(
  issue: CaseDetail,
  id: unknown,
  typed: Record<string, unknown>
): Entry[] {
  const found = issue.actions.find((a) => a.id === id);
  if (!found)
    return [{ label: "The action", text: "It is not here any more." }];
  return [
    { label: "What must be done", text: found.title, typed: typed.title },
    {
      label: "Details",
      text: found.description ?? "",
      typed: typed.description,
    },
    {
      label: "Person responsible",
      text: found.owner_name ?? "A colleague",
      typed: typed.owner === found.owner_user_id ? found.owner_name : undefined,
    },
    {
      label: "To be done by",
      text: day(found.due_date),
      typed: typeof typed.due === "string" ? day(typed.due) : undefined,
    },
    { label: "Progress", text: found.progress_note ?? "", typed: typed.note },
    { label: "State", text: ACTION_STATES[found.status] },
  ];
}

function whys(issue: CaseDetail, typed: Record<string, unknown>): Entry[] {
  const now = issue.investigation?.why_steps ?? [];
  const mine = (typed.why_steps ?? []) as typeof now;
  const steps = Array.from(
    { length: Math.max(now.length, mine.length) },
    (_, i): Entry[] => [
      {
        label: `Why ${i + 1}: the question`,
        text: now[i]?.question ?? "",
        typed: mine[i]?.question ?? "",
      },
      {
        label: `Why ${i + 1}: the answer`,
        text: now[i]?.answer ?? "",
        typed: mine[i]?.answer ?? "",
      },
    ]
  );
  return [
    ...steps.flat(),
    {
      label: "Root cause",
      text: issue.investigation?.root_cause ?? "",
      typed: typed.root_cause,
    },
  ];
}

function entries(
  issue: CaseDetail,
  part: Part,
  typed: Record<string, unknown>
): Entry[] {
  const inv = issue.investigation;
  switch (part) {
    case "details":
      return details(issue, typed);
    case "action":
      return action(issue, typed.action, typed);
    case "whys":
      return whys(issue, typed);
    case "happened":
      return [
        {
          label: "What happened",
          text: inv?.what_happened ?? "",
          typed: typed.what_happened,
        },
        {
          label: "Unsafe acts",
          text: inv?.unsafe_acts ?? "",
          typed: typed.unsafe_acts,
        },
        {
          label: "Unsafe conditions",
          text: inv?.unsafe_conditions ?? "",
          typed: typed.unsafe_conditions,
        },
      ];
    case "factors":
      return [
        {
          label: "Factors ticked now",
          text: inv?.contributing_factors.map((f) => f.name).join(", ") ?? "",
        },
      ];
    case "risk":
      return [
        { label: "Short title", text: issue.title },
        { label: "What was reported", text: issue.description ?? "" },
        {
          label: "Before the measures",
          text: rating(latestRisk(issue, "initial")),
        },
        {
          label: "After the measures",
          text: rating(latestRisk(issue, "residual")),
        },
      ];
    default:
      return [];
  }
}

/**
 * What a part of the issue says now, where that is different from what the
 * person entered. A field their form does not ask is always named.
 */
export function standing(
  issue: CaseDetail,
  part: Part,
  typed: Record<string, unknown>
): Standing[] {
  const found = entries(issue, part, typed)
    .filter((e) => e.typed === undefined || (e.typed ?? "") !== e.text)
    .map(({ label, text }) => ({ label, text: text || "Empty" }));
  return found.length ? found : SAME;
}
