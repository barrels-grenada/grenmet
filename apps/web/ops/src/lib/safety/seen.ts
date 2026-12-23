import { createHash } from "node:crypto";
import type { CaseDetail } from "@barrelsgd/api-client";
import { latestRisk } from "@/lib/safety/words";

/** The parts of an issue two people can change at once, each on its own form. */
export type Part =
  | "action"
  | "details"
  | "factors"
  | "happened"
  | "review"
  | "risk"
  | "stage"
  | "whys";

function contents(issue: CaseDetail, part: Part, actionId?: string): unknown {
  const inv = issue.investigation ?? null;
  switch (part) {
    case "action": {
      const a = issue.actions.find((x) => x.id === actionId);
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
    }
    case "details":
      return [
        issue.title,
        issue.description,
        issue.location,
        issue.occurred_at,
        issue.status,
      ];
    case "factors":
      return inv && [inv.status, inv.contributing_factors.map((f) => f.id)];
    case "happened":
      return (
        inv && [
          inv.status,
          inv.what_happened,
          inv.unsafe_acts,
          inv.unsafe_conditions,
        ]
      );
    case "whys":
      return (
        inv && [
          inv.status,
          inv.why_steps.map((s) => [s.question, s.answer]),
          inv.root_cause,
        ]
      );
    case "review":
      return (
        inv && [
          inv.status,
          inv.what_happened,
          inv.unsafe_acts,
          inv.unsafe_conditions,
          inv.why_steps.map((s) => [s.question, s.answer]),
          inv.root_cause,
          inv.contributing_factors.map((f) => [f.id, f.name]),
        ]
      );
    case "risk":
      return [
        latestRisk(issue, "initial")?.id,
        latestRisk(issue, "residual")?.id,
        latestRisk(issue, "residual")?.accepted_at,
        issue.status,
      ];
    default:
      return [
        issue.status,
        inv?.status,
        issue.actions.map((a) => [a.id, a.status]),
        latestRisk(issue, "residual")?.id,
        latestRisk(issue, "residual")?.accepted_at,
      ];
  }
}

/**
 * A short print of what the person saw, sent back with their form. The write
 * compares it with a fresh read, so nobody replaces another person's words
 * without knowing. It covers the content, not `updated_at`: that does not move
 * when only the ticked factors change. A few milliseconds between that read and
 * the write stay open until the API takes the expected version itself.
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
