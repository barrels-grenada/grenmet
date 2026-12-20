import { beforeEach, describe, expect, it, vi } from "vitest";

const reads = vi.hoisted(() => ({
  audit: vi.fn(),
  billing: vi.fn(),
  listings: vi.fn(),
  moderation: vi.fn(),
  probe: vi.fn(),
  report: vi.fn(),
}));

vi.mock("@/lib/audit-api", () => ({ listAuditEntriesSince: reads.audit }));
vi.mock("@/lib/billing-api", () => ({ getReceivables: reads.billing }));
vi.mock("@/lib/bookings-listing-api", () => ({
  listListingReviews: reads.listings,
}));
vi.mock("@/lib/moderation-api", () => ({
  listVerificationCases: reads.moderation,
}));
vi.mock("@/lib/report-error", () => ({ reportError: reads.report }));
vi.mock("@/lib/auth-config", () => ({
  getAuthConfig: () => ({ authApiBaseUrl: "http://api", authApiPrefix: "/v1" }),
}));
vi.mock("@/lib/status", async (importOriginal) => ({
  ...(await importOriginal<typeof import("@/lib/status")>()),
  probeApi: reads.probe,
}));

const { loadDashboard } = await import("./dashboard-data");

const NOW = new Date("2026-12-19T15:00:00Z");
const superuser = {
  accessToken: "tok",
  isSuperuser: true,
  keys: [] as string[],
};
const holder = (...keys: string[]) => ({
  accessToken: "tok",
  isSuperuser: false,
  keys: ["app.barrels-admin.access", ...keys],
});

const page = (data: unknown[], count = data.length) => ({
  data,
  count,
  page: 1,
  size: 25,
});

describe("loadDashboard", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    reads.probe.mockResolvedValue({
      kind: "response",
      status: 200,
      body: true,
    });
    reads.moderation.mockResolvedValue(page([]));
    reads.listings.mockResolvedValue(page([]));
    reads.audit.mockResolvedValue({ data: [], limit: 10, next_cursor: null });
    reads.billing.mockResolvedValue({
      as_of: "2026-12-19",
      currency: "XCD",
      total_outstanding_minor: 0,
      buckets: [],
    });
  });

  it("reads nothing for a holder with no key beyond console access", async () => {
    const result = await loadDashboard(holder(), NOW);
    expect(result).toEqual({
      audit: { kind: "hidden" },
      billing: { kind: "hidden" },
      decisions: { kind: "hidden" },
      status: { kind: "hidden" },
    });
    for (const read of Object.values(reads))
      expect(read).not.toHaveBeenCalled();
  });

  it("reads only what each key opens", async () => {
    const result = await loadDashboard(
      holder("audit.entries.read", "billing.manage"),
      NOW
    );
    expect(result.audit.kind).toBe("ready");
    expect(result.billing.kind).toBe("ready");
    expect(result.decisions.kind).toBe("hidden");
    expect(reads.moderation).not.toHaveBeenCalled();
    expect(reads.listings).not.toHaveBeenCalled();
    expect(reads.probe).not.toHaveBeenCalled();
  });

  it("gives a listing reviewer only the listing queues", async () => {
    await loadDashboard(holder("bookings.listing.approve"), NOW);
    expect(reads.listings).toHaveBeenCalledTimes(2);
    expect(reads.moderation).not.toHaveBeenCalled();
  });

  it("asks the audit log only for the last hour", async () => {
    await loadDashboard(holder("audit.entries.read"), NOW);
    expect(reads.audit).toHaveBeenCalledWith(
      "tok",
      new Date("2026-12-19T14:00:00Z"),
      10
    );
  });

  it("gives a superuser every section, with the three health tiles", async () => {
    const result = await loadDashboard(superuser, NOW);
    expect(reads.moderation).toHaveBeenCalledTimes(1);
    expect(reads.probe).toHaveBeenCalledTimes(2);
    expect(result.status).toMatchObject({ kind: "ready" });
    if (result.status.kind === "ready") {
      expect(result.status.value.map((tile) => tile.value)).toEqual([
        "OK",
        "OK",
        "Unknown",
      ]);
    }
  });

  it("totals the queues but lists only the oldest", async () => {
    const cases = Array.from({ length: 10 }, (_, i) => ({
      organisation_id: `org-${i}`,
      name: `Org ${i}`,
      requested_at: `2026-12-${String(i + 1).padStart(2, "0")}T10:00:00Z`,
    }));
    reads.moderation.mockResolvedValue(page(cases, 14));
    const { decisions } = await loadDashboard(superuser, NOW);
    expect(decisions.kind).toBe("ready");
    if (decisions.kind === "ready") {
      expect(decisions.value.total).toBe(14);
      expect(decisions.value.items).toHaveLength(8);
      expect(decisions.value.items[0]?.id).toBe("verification-org-0");
    }
  });

  it("counts a business that is both waiting and flagged once", async () => {
    const both = {
      organisation_id: "org-x",
      display_name: "Both Ltd",
      sender_name_flagged_at: "2026-12-18T09:00:00Z",
    };
    reads.listings.mockResolvedValue(page([both], 1));
    const { decisions } = await loadDashboard(
      holder("bookings.listing.approve"),
      NOW
    );
    expect(decisions.kind).toBe("ready");
    if (decisions.kind === "ready") {
      expect(decisions.value.items).toHaveLength(1);
      // The flagged row wins: it carries the reason, the date and its link.
      expect(decisions.value.items[0]).toMatchObject({
        detail: "sender name flagged, asked yesterday",
        href: "/bookings/listings?queue=flagged",
        since: "2026-12-18T09:00:00Z",
      });
      expect(decisions.value.total).toBe(1);
      expect(decisions.value.exact).toBe(false);
    }
  });

  it("keeps the queues that answered when one fails, and reports the failure", async () => {
    reads.listings.mockRejectedValueOnce(new Error("boom"));
    const { decisions } = await loadDashboard(superuser, NOW);
    expect(decisions).toMatchObject({ kind: "ready", value: { failed: 1 } });
    expect(reads.report).toHaveBeenCalledWith(
      expect.any(Error),
      "overview-decisions"
    );
  });

  it("marks a section unavailable when every read fails", async () => {
    reads.moderation.mockRejectedValue(new Error("down"));
    reads.listings.mockRejectedValue(new Error("down"));
    reads.audit.mockRejectedValue(new Error("down"));
    reads.billing.mockRejectedValue(new Error("down"));
    const result = await loadDashboard(superuser, NOW);
    expect(result.decisions).toEqual({ kind: "unavailable" });
    expect(result.audit).toEqual({ kind: "unavailable" });
    expect(result.billing).toEqual({ kind: "unavailable" });
  });
});
