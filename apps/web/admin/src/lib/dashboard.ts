/**
 * Overview mapping. Pure functions that turn what the API returned into what
 * the dashboard draws, so every state is tested without a network. Nothing
 * here decides who may see what: `dashboard-data.ts` gates each read by key.
 */

import type {
  AuditEntryAdminPublic,
  BookingListingReview,
  ReceivablesPublic,
  VerificationCase,
} from "@barrelsgd/api-client";
import { formatMinor } from "@/lib/invoice-form";
import type { StatusCardData, StatusTone } from "@/lib/status";

export const STATUS_WORD: Record<StatusTone, "OK" | "Problem" | "Unknown"> = {
  ok: "OK",
  down: "Problem",
  unknown: "Unknown",
};

export interface StatusTileData {
  /** Tints the status text; the words say it too, so colour is never the only signal. */
  attention: boolean;
  id: string;
  label: string;
  status: string;
  value: "OK" | "Problem" | "Unknown";
}

/** A health card as a tile: OK, Problem or Unknown, then what was seen. */
export function statusTile(card: StatusCardData): StatusTileData {
  return {
    id: card.id,
    label: card.title,
    value: STATUS_WORD[card.tone],
    status: `${card.summary}. ${card.detail}`,
    attention: card.tone === "down",
  };
}

export interface Decision {
  detail: string;
  href: string;
  id: string;
  /** What kind of decision, written out: "Organiser verification". */
  kind: string;
  /** When it started waiting; null when the API does not say. */
  since: string | null;
  title: string;
}

const HOUR_MS = 3_600_000;
const DAY_MS = 24 * HOUR_MS;

/** "just now", "today", "yesterday", "3 days ago". Future times read as "just now". */
export function relativeAge(iso: string, now: Date): string {
  const elapsed = now.getTime() - new Date(iso).getTime();
  if (elapsed < HOUR_MS) return "just now";
  if (elapsed < DAY_MS) return "today";
  if (elapsed < 2 * DAY_MS) return "yesterday";
  return `${Math.floor(elapsed / DAY_MS)} days ago`;
}

function asked(since: string | null, now: Date): string {
  return since ? `asked ${relativeAge(since, now)}` : "waiting";
}

export function verificationDecisions(
  cases: readonly VerificationCase[],
  now: Date
): Decision[] {
  return cases.map((row) => ({
    id: `verification-${row.organisation_id}`,
    kind: "Organiser verification",
    title: row.name,
    detail: asked(row.requested_at, now),
    since: row.requested_at,
    href: `/moderation/${encodeURIComponent(row.organisation_id)}`,
  }));
}

/** A new listing waiting for approval. The API gives no waiting-since time. */
export function pendingListingDecisions(
  rows: readonly BookingListingReview[]
): Decision[] {
  return rows.map((row) => ({
    id: `listing-${row.organisation_id}`,
    kind: "Bookings listing",
    title: row.display_name,
    detail: "new public page, waiting for approval",
    since: null,
    href: "/bookings/listings?queue=pending",
  }));
}

/** A listing staff must look at again: sender name flagged, or the owner left. */
export function flaggedListingDecisions(
  rows: readonly BookingListingReview[],
  now: Date
): Decision[] {
  return rows.map((row) => {
    const since = row.sender_name_flagged_at ?? row.owner_left_at ?? null;
    const why = row.sender_name_flagged_at
      ? "sender name flagged"
      : "owner has left";
    return {
      id: `listing-${row.organisation_id}`,
      kind: "Bookings listing",
      title: row.display_name,
      detail: `${why}, ${asked(since, now)}`,
      since,
      href: "/bookings/listings?queue=flagged",
    };
  });
}

/** True when `next` should replace `kept` for the same decision. */
function isOlder(next: Decision, kept: Decision): boolean {
  if (next.since === null) return false;
  if (kept.since === null) return true;
  return new Date(next.since).getTime() < new Date(kept.since).getTime();
}

/**
 * One list, oldest first, one row per id (a business both waiting and flagged
 * shows once). Items without a time follow the dated ones, in the order given.
 */
export function mergeDecisions(
  lists: readonly (readonly Decision[])[]
): Decision[] {
  // On a repeated id keep the dated row (the flagged one, with its reason and
  // its own link), and the earliest of two dated rows.
  const byId = new Map<string, Decision>();
  for (const decision of lists.flat()) {
    const kept = byId.get(decision.id);
    if (!kept || isOlder(decision, kept)) byId.set(decision.id, decision);
  }
  const all = [...byId.values()];
  const dated = all
    .filter((decision) => decision.since !== null)
    .sort(
      (a, b) =>
        new Date(a.since ?? 0).getTime() - new Date(b.since ?? 0).getTime()
    );
  return [...dated, ...all.filter((decision) => decision.since === null)];
}

export interface AuditLine {
  id: string;
  text: string;
  /** Grenada wall-clock time, "10:38". */
  time: string;
}

const GRENADA_TIME = new Intl.DateTimeFormat("en-GB", {
  timeZone: "America/Grenada",
  hour: "2-digit",
  minute: "2-digit",
  hourCycle: "h23",
});

/** Entries are shown as the API masks them; this only picks the words. */
export function auditLine(entry: AuditEntryAdminPublic): AuditLine {
  return {
    id: entry.id,
    time: GRENADA_TIME.format(new Date(entry.created_at)),
    text: `${entry.record_label}: ${entry.action} by ${entry.actor_name}`,
  };
}

export interface BillingSummary {
  asOf: string;
  outstanding: string;
  overdue: string;
  overdueInvoices: number;
}

/** Overdue is every ageing bucket past "current". */
export function billingSummary(report: ReceivablesPublic): BillingSummary {
  const late = report.buckets.filter((bucket) => bucket.bucket !== "current");
  const overdueMinor = late.reduce(
    (sum, bucket) => sum + bucket.outstanding_minor,
    0
  );
  const money = (minor: number) => `${report.currency} ${formatMinor(minor)}`;
  return {
    asOf: report.as_of,
    outstanding: money(report.total_outstanding_minor),
    overdue: money(overdueMinor),
    overdueInvoices: late.reduce(
      (sum, bucket) => sum + bucket.invoice_count,
      0
    ),
  };
}
