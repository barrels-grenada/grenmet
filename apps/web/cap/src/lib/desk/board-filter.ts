import type { CapAlertPublic, CapLifecycleState } from "@barrelsgd/api-client";

/** What a card says about its warning beyond the stage it sits in. */
export interface CardMark {
  /** A Cancel message no colleague has reviewed yet. */
  awaitingReview?: boolean;
  /** The Cancel message that withdrew it, and when it went out. */
  cancelled?: { at: string; messageId: string };
  /** Not published, and its end time has passed. */
  expired?: boolean;
  /** A Cancel message that matches no ended warning on the board. */
  loneCancel?: boolean;
  /** Published, but no part of it is in effect now: when the next part starts. */
  startsAt?: string;
}

export interface BoardSection {
  alerts: CapAlertPublic[];
  empty: string;
  /** The line under the title in a column (optional). */
  hint?: string;
  /** By alert id. */
  marks?: Readonly<Record<string, CardMark>>;
  /** Said under the hint when the column does not hold all it should. */
  note?: string;
  state: CapLifecycleState;
  title: string;
}

/** The chip for "show every stage". */
export const ALL_STATES = "ALL" as const;
/** The chip for self-approved warnings no colleague has reviewed yet. */
export const REVIEW_PENDING = "REVIEW_PENDING" as const;
export type BoardFilter =
  | CapLifecycleState
  | typeof ALL_STATES
  | typeof REVIEW_PENDING;

/** How many loaded warnings, in any stage, still wait for a colleague's review. */
export function reviewPendingCount(sections: readonly BoardSection[]): number {
  return sections.reduce(
    (total, section) =>
      total + section.alerts.filter((alert) => alert.review_pending).length,
    0
  );
}

/** Matches the headline or the identifier, ignoring case and surrounding spaces. */
export function matchesSearch(alert: CapAlertPublic, query: string): boolean {
  const needle = query.trim().toLowerCase();
  if (needle === "") return true;
  const headline = alert.info?.[0]?.headline ?? "";
  return (
    headline.toLowerCase().includes(needle) ||
    alert.identifier.toLowerCase().includes(needle)
  );
}

/**
 * The sections to show for a chip. "All" keeps every stage, including empty
 * ones. A chip only narrows to its own stage; it never hides an empty stage
 * by itself, and the search narrows rows but keeps each stage's heading.
 */
export function visibleSections(
  sections: readonly BoardSection[],
  filter: BoardFilter,
  query: string
): BoardSection[] {
  return sections
    .filter(
      (section) =>
        filter === ALL_STATES ||
        filter === REVIEW_PENDING ||
        section.state === filter
    )
    .map((section) => ({
      ...section,
      alerts: section.alerts.filter(
        (alert) =>
          matchesSearch(alert, query) &&
          (filter !== REVIEW_PENDING || alert.review_pending)
      ),
    }));
}
