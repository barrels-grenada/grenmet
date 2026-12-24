import type { FindingPublic } from "@barrelsgd/api-client";

/** The place the list is asked for: every one, one by name, or findings without. */
export type PlaceAsked =
  | { kind: "all" }
  | { kind: "at"; name: string }
  | { kind: "none" };

const AT = "at:";
const NONE = "none";

/** The place from the address of the page; anything else is every place. */
export function placeAsked(value: string | string[] | undefined): PlaceAsked {
  if (value === NONE) return { kind: "none" };
  const name =
    typeof value === "string" && value.startsWith(AT)
      ? value.slice(AT.length)
      : "";
  return name && name.length <= 200 ? { kind: "at", name } : { kind: "all" };
}

export function placeValue(place: PlaceAsked): string {
  if (place.kind === "at") return `${AT}${place.name}`;
  return place.kind === "none" ? NONE : "";
}

const dayOf = (time: Date) =>
  time.toLocaleDateString("en-CA", { timeZone: "America/Grenada" });

/** In days of the calendar: found last night is open for one day this morning. */
export function openFor(raisedAt: string, now: number): string {
  const [first, today] = [new Date(raisedAt), new Date(now)].map((time) =>
    Date.parse(dayOf(time))
  ) as [number, number];
  const days = Math.max(0, Math.round((today - first) / 86_400_000));
  if (days === 0) return "Open since today";
  return days === 1 ? "Open for 1 day" : `Open for ${days} days`;
}

/** Whether the day to solve it by is over, by the calendar of the airport. */
export function isOverdue(solveBefore: string, now: number): boolean {
  return solveBefore < dayOf(new Date(now));
}

type Held = Pick<
  FindingPublic,
  | "awaiting_check"
  | "status"
  | "work_order_assigned_to"
  | "work_order_assigned_to_name"
  | "work_order_id"
  | "work_order_reason"
  | "work_order_status"
  | "work_order_taken"
  | "work_order_team"
>;

/** How an order ended without the finding being solved (`messages.py`). */
const CAME_BACK: Partial<Record<string, string>> = {
  cancelled: "the work order was cancelled",
  not_solved: "the fault is still there after the last work order",
  refused: "no work order was made",
};

/** Who has it now, or what it waits for. */
export function whoHasIt(finding: Held, me: string): string {
  if (finding.awaiting_check) return "The work is done and waits for a check";
  if (finding.status === "open") {
    const why = finding.work_order_reason;
    const how = CAME_BACK[finding.work_order_status ?? ""];
    return `Nobody: ${how ?? "no work order yet"}${how && why ? `. ${why}` : ""}`;
  }
  if (!finding.work_order_id) return "A work order is asked for and on its way";
  if (finding.work_order_assigned_to === me) return "You";
  if (finding.work_order_assigned_to) {
    return finding.work_order_assigned_to_name ?? "Somebody without a name";
  }
  if (finding.work_order_team) return `Team ${finding.work_order_team}`;
  // FastAPI names the person only to somebody who may read work orders.
  return finding.work_order_taken
    ? "Somebody has the work order. Your role does not show who"
    : "Nobody has taken the work order yet";
}
