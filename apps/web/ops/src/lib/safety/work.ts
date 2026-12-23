import type {
  CaseActionPublic,
  CaseDetail,
  CasePublic,
  CaseRiskBand,
  CaseStatus,
} from "@barrelsgd/api-client";
import {
  currentRisk,
  daysLeft,
  latestRisk,
  riskLeft,
} from "@/lib/safety/words";

/**
 * What the page knows about the person's rights. Owners and admins hold every
 * key; for a member the API has no route that says which keys they hold, so the
 * page must say "if your role allows it" and leave the answer to FastAPI.
 */
export type Rights = "all" | "unknown";

/** An open issue on the list; `detail` is null when only its summary was read. */
export interface OpenIssue {
  detail: CaseDetail | null;
  issue: CasePublic;
}

export function isLate(action: CaseActionPublic, today: string): boolean {
  return action.status === "open" && daysLeft(action.due_date, today) < 0;
}

export type Decision =
  | { action: CaseActionPublic; issue: CaseDetail; kind: "verify" }
  | { issue: CaseDetail; kind: "accept" | "approve" };

export interface MyWork {
  /** Open actions the person is responsible for, the most urgent first. */
  actions: { action: CaseActionPublic; issue: CaseDetail }[];
  /** Decisions the rules let this person take: never on their own work. */
  decisions: Decision[];
  /** Investigations this person sent for approval and got back. */
  returned: CaseDetail[];
}

export function decisionsOn(issue: CaseDetail, me: string): Decision[] {
  const found: Decision[] = [];
  const investigation = issue.investigation;
  if (
    investigation?.status === "submitted" &&
    investigation.submitted_by !== me
  ) {
    found.push({ issue, kind: "approve" });
  }
  const residual = riskLeft(issue);
  if (
    residual?.band === "tolerable" &&
    !residual.accepted_at &&
    residual.assessed_by !== me
  ) {
    found.push({ issue, kind: "accept" });
  }
  for (const action of issue.actions) {
    if (action.status === "done" && action.owner_user_id !== me) {
      found.push({ action, issue, kind: "verify" });
    }
  }
  return found;
}

export function myWork(issues: readonly CaseDetail[], me: string): MyWork {
  const open = issues.filter((i) => i.status !== "closed");
  return {
    actions: open
      .flatMap((issue) =>
        issue.actions
          .filter((a) => a.status === "open" && a.owner_user_id === me)
          .map((action) => ({ action, issue }))
      )
      .sort((a, b) => a.action.due_date.localeCompare(b.action.due_date)),
    decisions: open.flatMap((issue) => decisionsOn(issue, me)),
    returned: open.filter(
      ({ investigation }) =>
        investigation?.status === "draft" &&
        investigation.return_reason &&
        investigation.submitted_by === me
    ),
  };
}

export const LEVELS = [
  "intolerable",
  "tolerable",
  "acceptable",
  "none",
] as const;
export type Level = (typeof LEVELS)[number];

const URGENCY: Record<CaseRiskBand, number> = {
  intolerable: 1,
  tolerable: 2,
  acceptable: 4,
};

function urgency({ detail }: OpenIssue, today: string): number {
  if (!detail) return 3;
  if (detail.actions.some((a) => isLate(a, today))) return 0;
  const risk = currentRisk(detail);
  return risk ? URGENCY[risk.band] : 3;
}

/** Late actions first, then the highest risk, then the newest. */
export function mostUrgentFirst(
  issues: readonly OpenIssue[],
  today: string
): OpenIssue[] {
  return [...issues].sort(
    (a, b) =>
      urgency(a, today) - urgency(b, today) ||
      b.issue.created_at.localeCompare(a.issue.created_at)
  );
}

/** An issue whose detail was not read cannot be said to match a risk level. */
export function matches(
  { detail, issue }: OpenIssue,
  filter: { level?: Level; status?: CaseStatus }
): boolean {
  if (filter.status && issue.status !== filter.status) return false;
  if (!filter.level) return true;
  if (!detail) return false;
  return (currentRisk(detail)?.band ?? "none") === filter.level;
}

export interface CloseCheck {
  done: boolean;
  text: string;
}

/** FastAPI's rules for closing, shown before the person tries. */
export function closeChecks(issue: CaseDetail): CloseCheck[] {
  const waiting = issue.actions.filter((a) => a.status !== "verified").length;
  const residual = riskLeft(issue);
  const checks: CloseCheck[] = [
    {
      done: waiting === 0,
      text:
        waiting === 0
          ? "No corrective action is waiting to be checked"
          : `${waiting} corrective ${waiting === 1 ? "action is" : "actions are"} not checked yet`,
    },
  ];
  if (!residual) {
    checks.push({
      done: false,
      text: latestRisk(issue, "residual")
        ? "The risk was rated again since. Assess the risk after the measures once more"
        : "The risk after the measures is not assessed yet",
    });
  } else if (residual.band === "intolerable") {
    checks.push({
      done: false,
      text: "The risk is still intolerable. Lower it and assess it again",
    });
  } else if (residual.band === "tolerable" && !residual.accepted_at) {
    checks.push({
      done: false,
      text: "A manager has not accepted the risk that is left yet",
    });
  } else {
    checks.push({
      done: true,
      text: "The risk that is left is acceptable or accepted",
    });
  }
  return checks;
}

/** "No risk found" closes a report only while nothing above acceptable was rated. */
export function mayCloseAsNoRisk(issue: CaseDetail): boolean {
  return (
    issue.actions.every((a) => a.status === "verified") &&
    issue.risk_assessments.every((a) => a.band === "acceptable")
  );
}

/** What the draft still needs before FastAPI takes it for approval. */
export function missingBeforeApproval(issue: CaseDetail): string[] {
  const draft = issue.investigation;
  const missing: string[] = [];
  if (!draft?.what_happened) missing.push("what happened");
  if (!draft?.why_steps.length) missing.push("at least one why");
  else if (draft.why_steps.some((s) => !s.answer))
    missing.push("an answer to every why");
  if (!draft?.root_cause) missing.push("the root cause");
  return missing;
}
