import type { TrainingMatrixCell, TrainingStatus } from "@barrelsgd/api-client";

/** Each status in words with its badge tone: the word carries the meaning. */
export const TRAINING_STATUS: Record<
  TrainingStatus,
  {
    label: string;
    variant: "solid-success" | "solid-warning" | "solid-error" | "solid-light";
  }
> = {
  valid: { label: "Valid", variant: "solid-success" },
  ends_soon: { label: "Ends soon", variant: "solid-warning" },
  ended: { label: "Ended", variant: "solid-error" },
  missing: { label: "Missing", variant: "solid-error" },
  not_needed: { label: "Not needed", variant: "solid-light" },
};

/** "3 Mar 2027": short enough for a table cell. */
export function shortDate(isoDate: string): string {
  const date = new Date(`${isoDate}T00:00:00Z`);
  if (Number.isNaN(date.getTime())) {
    return isoDate;
  }
  return new Intl.DateTimeFormat("en-GB", {
    day: "numeric",
    month: "short",
    timeZone: "UTC",
    year: "numeric",
  }).format(date);
}

/** The date beside a status, or nothing when the training does not end. */
export function statusDate(cell: TrainingMatrixCell): string {
  if (!cell.ends_on) {
    return "";
  }
  return cell.status === "ended"
    ? `on ${shortDate(cell.ends_on)}`
    : `until ${shortDate(cell.ends_on)}`;
}

/** The organisation's own reminder days, in one sentence. */
export function reminderWords(days: number[]): string {
  if (days.length === 0) {
    return "No reminders are sent before training ends.";
  }
  const list = new Intl.ListFormat("en-GB").format(days.map(String));
  return `You get a reminder ${list} ${days.length === 1 && days[0] === 1 ? "day" : "days"} before training ends.`;
}

/** "Counts for 24 months", or that it does not end by itself. */
export function periodWords(months: number | null | undefined): string {
  if (!months) {
    return "Does not end by itself";
  }
  return `Counts for ${months} ${months === 1 ? "month" : "months"}`;
}
