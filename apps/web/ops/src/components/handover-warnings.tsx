import type { OpsLogHandoverSummary } from "@barrelsgd/api-client";

/** A minute either way is the form's own rounding, not a gap. */
const TOLERANCE_MS = 60 * 1000;

function when(iso: string) {
  return new Date(iso).toLocaleString("en-GB", {
    timeZone: "America/Grenada",
    dateStyle: "short",
    timeStyle: "short",
  });
}

function warningsOf(h: OpsLogHandoverSummary): string[] {
  const lines: string[] = [];
  if (h.previous_period_to) {
    const gap = Date.parse(h.period_from) - Date.parse(h.previous_period_to);
    if (gap > TOLERANCE_MS) {
      lines.push(
        `Gap: the shift before ended ${when(h.previous_period_to)}; nothing covers the time between.`
      );
    } else if (-gap > TOLERANCE_MS) {
      lines.push(
        `Overlap: the shift before ended ${when(h.previous_period_to)}.`
      );
    }
  }
  const items = (n: number) =>
    n === 1 ? "1 private item" : `${n} private items`;
  if (h.acknowledger_missed_private > 0) {
    lines.push(
      `The person who acknowledged did not see ${items(h.acknowledger_missed_private)}.`
    );
  } else if (
    h.created_by_me &&
    !h.acknowledged_at &&
    h.private_item_count > 0
  ) {
    lines.push(
      `${items(h.private_item_count)} won't be shown to people without access. Tell them in person.`
    );
  }
  return lines;
}

/** Gaps, overlaps and private items the next shift may not see. */
export function HandoverWarnings({
  handover,
}: {
  handover: OpsLogHandoverSummary;
}) {
  return warningsOf(handover).map((line) => (
    <p
      className="border-destructive mt-2 rounded-md border px-4 py-2 text-sm"
      key={line}
      role="note"
    >
      {line}
    </p>
  ));
}
