import type { CaseDetail } from "@barrelsgd/api-client";
import { outdated, riskLeft } from "@/lib/safety/words";

/**
 * What the person may do, from the keys FastAPI says they hold. It decides which
 * buttons are shown; FastAPI still decides each request.
 */
export interface Rights {
  /** Accept a tolerable risk that is left. */
  accept: boolean;
  /** Approve an investigation, send it back, or record that none is needed. */
  approve: boolean;
  /** Close an issue and open it again. */
  close: boolean;
  /** Report issues and work on them. */
  write: boolean;
}

export function rightsFrom(programme: string, keys: readonly string[]): Rights {
  const holds = (key: string) => keys.includes(`${programme}.${key}`);
  const write = holds("cases.write");
  return {
    accept: holds("risk.accept"),
    approve: holds("investigation.approve"),
    // The route for the steps needs the write key as well.
    close: write && holds("cases.close"),
    write,
  };
}

export const LEVELS = [
  "intolerable",
  "tolerable",
  "acceptable",
  "none",
] as const;
export type Level = (typeof LEVELS)[number];

const RATE_AGAIN = {
  again:
    "The risk was assessed again since. Assess the risk after the measures once more",
  reopened:
    "The issue was opened again since. Assess the risk after the measures once more",
} as const;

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
  const why = outdated(issue);
  if (why) {
    checks.push({ done: false, text: RATE_AGAIN[why] });
  } else if (!residual) {
    checks.push({
      done: false,
      text: "The risk after the measures is not assessed yet",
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
