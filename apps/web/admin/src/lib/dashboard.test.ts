import type {
  AuditEntryAdminPublic,
  BookingListingReview,
  ReceivablesPublic,
  VerificationCase,
} from "@barrelsgd/api-client";
import { describe, expect, it } from "vitest";
import {
  auditLine,
  billingSummary,
  flaggedListingDecisions,
  mergeDecisions,
  pendingListingDecisions,
  relativeAge,
  statusTile,
  verificationDecisions,
} from "./dashboard";

const NOW = new Date("2026-12-19T15:00:00Z");

describe("statusTile", () => {
  const card = {
    id: "api-readiness",
    title: "API and database",
    summary: "Not ready",
    detail: "The database is unreachable.",
  };

  it("writes Problem and flags attention for a failing check", () => {
    expect(statusTile({ ...card, tone: "down" })).toMatchObject({
      value: "Problem",
      attention: true,
      status: "Not ready. The database is unreachable.",
    });
  });

  it("writes OK and Unknown, never flagging them", () => {
    expect(statusTile({ ...card, tone: "ok" })).toMatchObject({
      value: "OK",
      attention: false,
    });
    expect(statusTile({ ...card, tone: "unknown" })).toMatchObject({
      value: "Unknown",
      attention: false,
    });
  });
});

describe("relativeAge", () => {
  it.each([
    ["2026-12-19T14:30:00Z", "just now"],
    ["2026-12-19T09:00:00Z", "today"],
    ["2026-12-18T10:00:00Z", "yesterday"],
    ["2026-12-16T10:00:00Z", "3 days ago"],
    ["2026-12-20T10:00:00Z", "just now"],
  ])("%s reads %s", (iso, words) => {
    expect(relativeAge(iso, NOW)).toBe(words);
  });
});

const verification = (over: Partial<VerificationCase>): VerificationCase => ({
  organisation_id: "org 1",
  organiser_id: "11111111-1111-4111-8111-111111111111",
  organiser_slug: "clean-isle",
  name: "Clean Isle Services Ltd",
  verification_status: "pending",
  requested_at: "2026-12-16T10:00:00Z",
  ...over,
});

const listing = (
  over: Partial<BookingListingReview>
): BookingListingReview => ({
  organisation_id: "org-2",
  public_slug: "grand-anse",
  display_name: "Grand Anse Hair Studio",
  listed: false,
  listing_approved_at: null,
  listing_approved_by_user_id: null,
  self_created: true,
  owner_left_at: null,
  ...over,
});

describe("decisions", () => {
  it("maps a verification request to its review page, with its age", () => {
    expect(verificationDecisions([verification({})], NOW)).toEqual([
      {
        id: "verification-org 1",
        kind: "Organiser verification",
        title: "Clean Isle Services Ltd",
        detail: "asked 3 days ago",
        since: "2026-12-16T10:00:00Z",
        href: "/moderation/org%201",
      },
    ]);
  });

  it("maps a waiting listing without inventing a time", () => {
    const [decision] = pendingListingDecisions([listing({})]);
    expect(decision).toMatchObject({
      title: "Grand Anse Hair Studio",
      since: null,
      href: "/bookings/listings?queue=pending",
    });
  });

  it("says why a flagged listing needs a look", () => {
    const [flagged, left] = flaggedListingDecisions(
      [
        listing({ sender_name_flagged_at: "2026-12-18T09:00:00Z" }),
        listing({
          organisation_id: "org-3",
          owner_left_at: "2026-12-19T01:00:00Z",
        }),
      ],
      NOW
    );
    expect(flagged?.detail).toBe("sender name flagged, asked yesterday");
    expect(left?.detail).toBe("owner has left, asked today");
  });

  it("merges oldest first and puts undated items last, in order", () => {
    const merged = mergeDecisions([
      pendingListingDecisions([listing({})]),
      verificationDecisions(
        [
          verification({
            organisation_id: "new",
            requested_at: "2026-12-18T00:00:00Z",
          }),
          verification({
            organisation_id: "old",
            requested_at: "2026-12-10T00:00:00Z",
          }),
        ],
        NOW
      ),
    ]);
    expect(merged.map((d) => d.id)).toEqual([
      "verification-old",
      "verification-new",
      "listing-org-2",
    ]);
  });
});

describe("mergeDecisions on a repeated id", () => {
  const both = listing({ sender_name_flagged_at: "2026-12-18T09:00:00Z" });

  it("keeps the flagged row whichever queue comes first", () => {
    const pending = pendingListingDecisions([both]);
    const flagged = flaggedListingDecisions([both], NOW);
    for (const lists of [
      [pending, flagged],
      [flagged, pending],
    ]) {
      const merged = mergeDecisions(lists);
      expect(merged).toHaveLength(1);
      expect(merged[0]).toMatchObject({
        href: "/bookings/listings?queue=flagged",
        since: "2026-12-18T09:00:00Z",
      });
    }
  });
});

describe("auditLine", () => {
  it("shows Grenada wall-clock time and who did what", () => {
    const entry = {
      id: "22222222-2222-4222-8222-222222222222",
      record_label: "Feature flag events.door_v2",
      action: "update",
      actor_name: "Ada",
      created_at: "2026-12-19T14:38:00Z",
    } as AuditEntryAdminPublic;
    expect(auditLine(entry)).toEqual({
      id: entry.id,
      time: "10:38",
      text: "Feature flag events.door_v2: update by Ada",
    });
  });
});

describe("billingSummary", () => {
  const report = {
    as_of: "2026-12-19",
    currency: "XCD",
    total_outstanding_minor: 1_234_500,
    buckets: [
      { bucket: "current", invoice_count: 4, outstanding_minor: 1_000_000 },
      { bucket: "days_1_30", invoice_count: 1, outstanding_minor: 200_000 },
      { bucket: "over_90", invoice_count: 2, outstanding_minor: 34_500 },
    ],
  } as ReceivablesPublic;

  it("totals everything past current as overdue", () => {
    expect(billingSummary(report)).toEqual({
      asOf: "2026-12-19",
      outstanding: "XCD 12,345.00",
      overdue: "XCD 2,345.00",
      overdueInvoices: 3,
    });
  });

  it("reads nothing overdue as zero, not as missing", () => {
    expect(
      billingSummary({
        ...report,
        buckets: [report.buckets[0]],
      } as ReceivablesPublic)
    ).toMatchObject({ overdue: "XCD 0.00", overdueInvoices: 0 });
  });
});
