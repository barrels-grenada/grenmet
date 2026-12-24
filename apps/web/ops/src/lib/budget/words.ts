import type {
  BudgetCurrency,
  BudgetRequestPublic,
  BudgetRequestStatus,
  BudgetStep,
  BudgetStepState,
} from "@barrelsgd/api-client";

export const STATUS_WORDS: Record<BudgetRequestStatus, string> = {
  approved: "Approved, waits for the accounts office",
  cancelled: "Cancelled",
  draft: "Draft, not sent",
  received: "With the accounts office",
  rejected: "Refused",
  waiting_director: "Waits for the director",
  waiting_general: "Waits for the general manager",
  waiting_manager: "Waits for the department manager",
};

export const STEP_WORDS: Record<BudgetStep, string> = {
  director: "Director",
  general: "General manager",
  manager: "Department manager",
};

export const STATE_WORDS: Record<BudgetStepState, string> = {
  approved: "Approved",
  not_needed: "Not needed, because this step belongs to the person who asked",
  pending: "Not yet",
  rejected: "Refused",
  returned: "Sent back for changes",
  waiting: "Waits for a decision",
};

/** A draft that somebody who decides sent back. */
export const cameBack = ({ round, status }: BudgetRequestPublic) =>
  status === "draft" && round > 1;

/** What the request waits for; a deputy signs in the place of a holder who asks. */
export function stateOf(request: BudgetRequestPublic): string {
  if (cameBack(request)) return "Sent back for changes";
  return request.status === "waiting_general" && request.general_by_deputy
    ? "Waits for the deputy of the general manager"
    : STATUS_WORDS[request.status];
}

/** An amount in cents as money. Every currency offered has two decimals. */
export function money(minor: number, currency: BudgetCurrency): string {
  return `${currency} ${(minor / 100).toLocaleString("en-GB", {
    maximumFractionDigits: 2,
    minimumFractionDigits: 2,
  })}`;
}

/** The same amount as a person types it. */
export const typedAmount = (minor: number) => (minor / 100).toFixed(2);
