import type { RequestStatus } from "@barrelsgd/api-client";
import { codeLabel } from "@/lib/my-record-format";

/** The kinds of form that have a list of their own under HR forms. */
export const FILED_KINDS = {
  absentee: {
    a: "an absentee report",
    list: "My absentee reports",
    make: "Report an absence",
    noun: "absentee report",
  },
  "shift-exchange": {
    a: "a shift exchange",
    list: "My shift exchanges",
    make: "Ask for a shift exchange",
    noun: "shift exchange",
  },
  status: {
    a: "a daily status report",
    list: "Daily status reports",
    make: "Write a daily status report",
    noun: "daily status report",
  },
} as const;

export type FiledKind = keyof typeof FILED_KINDS;

/** Kinds whose draft can be deleted: the ones above, and leave. */
export const DRAFT_KINDS = [
  "absentee",
  "leave",
  "shift-exchange",
  "status",
] as const;
export type DraftKind = (typeof DRAFT_KINDS)[number];

/** Never sent, or returned: its author can still change it and send it. */
export function canChangeForm(status: RequestStatus): boolean {
  return status === "DRAFT" || status === "RETURNED";
}

const STATUS: Partial<
  Record<
    RequestStatus,
    {
      label: string;
      variant: "solid-success" | "solid-warning" | "solid-light";
    }
  >
> = {
  APPROVED: { label: "Approved", variant: "solid-success" },
  DRAFT: { label: "Draft, not sent", variant: "solid-light" },
  REJECTED: { label: "Not approved", variant: "solid-light" },
  RETURNED: { label: "Returned", variant: "solid-warning" },
  SUBMITTED: { label: "Waiting for approval", variant: "solid-warning" },
};

export function formStatus(status: RequestStatus) {
  return (
    STATUS[status] ?? {
      label: codeLabel(status),
      variant: "solid-light" as const,
    }
  );
}

const DONE: Record<string, (noun: string) => string> = {
  deleted: () => "The draft was deleted.",
  draft: () => "Saved as a draft. It is not sent yet.",
  sent: (noun) => `Your ${noun} was sent and is waiting for approval.`,
};

/** The notice for `?done=`; anything that is not ours says nothing. */
export function formDone(
  value: string | undefined,
  noun: string
): string | null {
  return value && Object.hasOwn(DONE, value)
    ? (DONE[value]?.(noun) ?? null)
    : null;
}
