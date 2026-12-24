import { createHash } from "node:crypto";
import type { CaseDetail, InvestigationPublic } from "@barrelsgd/api-client";
import { latestRisk } from "@/lib/safety/words";

/** The parts of an issue two people can change at once, each on its own form. */
export type Part =
  | "action"
  | "action-check"
  | "details"
  | "factors"
  | "happened"
  | "review"
  | "risk"
  | "stage"
  | "whys";

const NO_INVESTIGATION = {
  contributing_factors: [],
  root_cause: null,
  status: "draft",
  unsafe_acts: null,
  unsafe_conditions: null,
  what_happened: null,
  why_steps: [],
} satisfies Partial<InvestigationPublic>;

/** What was reported. Every decision is about it, so each of their prints has it. */
const reported = (issue: CaseDetail) => [
  issue.title,
  issue.description,
  issue.location,
  issue.occurred_at,
];

const investigated = (
  inv: Pick<InvestigationPublic, keyof typeof NO_INVESTIGATION>
) => [
  inv.status,
  inv.what_happened,
  inv.unsafe_acts,
  inv.unsafe_conditions,
  inv.why_steps.map((s) => [s.question, s.answer]),
  inv.root_cause,
  inv.contributing_factors.map((f) => [f.id, f.name]),
];

const oneAction = (issue: CaseDetail, id?: string) => {
  const a = issue.actions.find((x) => x.id === id);
  return a
    ? [
        a.title,
        a.description,
        a.owner_user_id,
        a.due_date,
        a.status,
        a.progress_note,
      ]
    : null;
};

function contents(issue: CaseDetail, part: Part, actionId?: string): unknown {
  // The first save creates the investigation. An empty draft must print the same,
  // or that save would look like a colleague's change to the other forms.
  const inv = issue.investigation ?? NO_INVESTIGATION;
  switch (part) {
    case "action":
      return oneAction(issue, actionId);
    // Checked against what was reported, and only this time it was done.
    case "action-check":
      return [
        reported(issue),
        oneAction(issue, actionId),
        issue.actions.find((x) => x.id === actionId)?.done_at,
      ];
    case "details":
      return [...reported(issue), issue.status];
    case "factors":
      return [inv.status, inv.contributing_factors.map((f) => f.id)];
    case "happened":
      return [
        inv.status,
        inv.what_happened,
        inv.unsafe_acts,
        inv.unsafe_conditions,
      ];
    case "whys":
      return [
        inv.status,
        inv.why_steps.map((s) => [s.question, s.answer]),
        inv.root_cause,
      ];
    case "review":
      return [reported(issue), investigated(inv)];
    case "risk":
      return [
        latestRisk(issue, "initial")?.id,
        latestRisk(issue, "residual")?.id,
        latestRisk(issue, "residual")?.accepted_at,
        issue.status,
        reported(issue),
      ];
    default:
      return [
        issue.status,
        reported(issue),
        investigated(inv),
        issue.actions.map((a) => [
          a.id,
          a.status,
          a.title,
          a.description,
          a.owner_user_id,
          a.due_date,
        ]),
        latestRisk(issue, "initial")?.id,
        latestRisk(issue, "residual")?.id,
        latestRisk(issue, "residual")?.accepted_at,
      ];
  }
}

/**
 * A short print of what the person saw, sent back with their form. The write
 * compares it with a fresh read, so nobody replaces another person's words
 * without knowing. It covers the content of one part, not `updated_at`: that is
 * one for the whole investigation, and would stop two people who write different
 * parts. The write itself carries the `updated_at` of the fresh read.
 */
export function seenPrint(
  issue: CaseDetail,
  part: Part,
  actionId?: string
): string {
  return createHash("sha256")
    .update(JSON.stringify([part, contents(issue, part, actionId) ?? null]))
    .digest("base64url")
    .slice(0, 22);
}
