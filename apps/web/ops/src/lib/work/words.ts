import type {
  WorkOrderPriority,
  WorkOrderPublic,
  WorkOrderStatus,
  WorkOrderStep,
} from "@barrelsgd/api-client";

export const STATUS_WORDS: Record<WorkOrderStatus, string> = {
  assigned: "Not started",
  cancelled: "Cancelled",
  closed: "Closed",
  done: "Done, waits for a check",
  in_progress: "Under way",
  open: "Nobody has it yet",
  waiting: "Waiting",
};

export const PRIORITY_WORDS: Record<WorkOrderPriority, string> = {
  high: "High priority",
  low: "Low priority",
  normal: "Normal priority",
  urgent: "Urgent",
};

const STEP_WORDS: Record<WorkOrderStep, string> = {
  assigned: "Given out",
  cancelled: "Cancelled",
  closed: "Checked and closed",
  completed: "Finished",
  edited: "Changed",
  finding_accepted: "Fault accepted as it is",
  finding_changed: "Level, date or photos of the fault changed",
  finding_solved: "Fault marked as solved",
  opened: "Reported",
  paused: "Paused",
  reassigned: "Given to somebody else",
  reopened: "Opened again",
  resumed: "Went on",
  sent_back: "Sent back to work",
  started: "Started",
};

/** What happened, in words; a step from a newer API gets neutral ones. */
export function stepWords(what: string): string {
  return Object.hasOwn(STEP_WORDS, what)
    ? STEP_WORDS[what as WorkOrderStep]
    : "Updated";
}

const OVER: ReadonlySet<WorkOrderStatus> = new Set([
  "cancelled",
  "closed",
  "done",
]);

/** Late by FastAPI's rule (`workorders/service.py`): due before now, not over. */
export function isLate(
  { due_at, status }: Pick<WorkOrderPublic, "due_at" | "status">,
  now: number
): boolean {
  return Boolean(due_at) && !OVER.has(status) && Date.parse(due_at ?? "") < now;
}

/** The work itself is finished or called off. */
export function isOver(status: WorkOrderStatus): boolean {
  return OVER.has(status);
}

/** Nothing can be added to it any more. */
export function isLocked(status: WorkOrderStatus): boolean {
  return status === "closed" || status === "cancelled";
}

/** Who has it, in words. */
export function holder(
  order: Pick<WorkOrderPublic, "assigned_to" | "assigned_to_name" | "team">,
  me: string
): string | null {
  if (order.assigned_to === me) return "Yours";
  if (order.assigned_to) return `With ${order.assigned_to_name ?? "somebody"}`;
  return order.team ? `Team ${order.team}` : null;
}

/** FastAPI's words for work about a person: the place is left out on purpose. */
const NO_PLACE = "Not given";

export function placeWords(place: string): string {
  return place === NO_PLACE ? "No place given" : place;
}
