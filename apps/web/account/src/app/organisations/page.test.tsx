// @vitest-environment jsdom
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const listMyOrganisations = vi.hoisted(() => vi.fn());
const canManageRewards = vi.hoisted(() => vi.fn());
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn().mockResolvedValue({ accessToken: "access" }),
}));
vi.mock("@/lib/account-organisations", () => ({ listMyOrganisations }));
const listMyWork = vi.hoisted(() => vi.fn(async () => [] as unknown[]));
vi.mock("@/lib/work", () => ({ listMyWork }));
vi.mock("@/lib/org-rewards", () => ({ canManageRewards }));
const listMyJoinRequests = vi.hoisted(() => vi.fn());
const listJoinRequestsTo = vi.hoisted(() => vi.fn());
vi.mock("@/lib/join-requests", () => ({
  listJoinRequestsTo,
  listMyJoinRequests,
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/app/organisations/join-actions", () => ({
  answerJoinRequestAction: vi.fn(),
  withdrawJoinRequestAction: vi.fn(),
}));
vi.mock("@/components/account-page", () => ({
  AccountPage: ({ children }: { children: React.ReactNode }) => (
    <main>{children}</main>
  ),
}));
vi.mock("@/components/settings-rows", () => ({
  SettingsSection: ({ children }: { children: React.ReactNode }) => (
    <section>{children}</section>
  ),
  SettingsRow: ({
    action,
    children,
    description,
    title,
  }: {
    action?: React.ReactNode;
    children?: React.ReactNode;
    description?: React.ReactNode;
    title: string;
  }) => (
    <div data-testid={title}>
      <h3>{title}</h3>
      <p>{description}</p>
      {action}
      {children}
    </div>
  ),
  StatusBadge: ({ children }: { children: React.ReactNode }) => (
    <span>{children}</span>
  ),
}));

import OrganisationsPage from "./page";

async function show(params: Record<string, string> = {}) {
  render(await OrganisationsPage({ searchParams: Promise.resolve(params) }));
}

function membership(overrides: Record<string, unknown> = {}) {
  return {
    joined_at: "2026-10-18T10:00:00Z",
    membership_id: "mem_1",
    role: "owner",
    status: "active",
    organisation: {
      id: "org_1",
      kind: "business",
      name: "Spice Isle Tours",
      slug: "spice-isle-tours",
      status: "active",
      verified_at: null,
    },
    ...overrides,
  };
}

beforeEach(() => {
  listMyJoinRequests.mockResolvedValue([]);
  listJoinRequestsTo.mockResolvedValue([]);
});
afterEach(() => vi.clearAllMocks());

function rewardsLink(name: string) {
  return within(screen.getByTestId(name)).queryByRole("link", {
    name: (text) => text.startsWith("Manage rewards"),
  });
}

const STAFF_STEP = /A GMS administrator must add a role/u;

describe("/organisations", () => {
  it("lists my memberships with the role in each", async () => {
    listMyOrganisations.mockResolvedValue([
      membership(),
      membership({
        membership_id: "mem_2",
        role: "member",
        organisation: {
          id: "org_2",
          kind: "client",
          name: "Grenada Airports",
          slug: "gaa",
          status: "active",
          verified_at: "2026-01-01T00:00:00Z",
        },
      }),
    ]);
    await show();
    expect(listMyOrganisations).toHaveBeenCalledWith("access");
    const tours = screen.getByTestId("Spice Isle Tours");
    expect(within(tours).getByText("Owner")).toBeTruthy();
    expect(within(tours).getByText("Joined 18 Oct 2026")).toBeTruthy();
    const airports = screen.getByTestId("Grenada Airports");
    expect(within(airports).getByText("Member")).toBeTruthy();
    expect(within(airports).getByText("Verified")).toBeTruthy();
  });

  it("explains how to join when there are none", async () => {
    listMyOrganisations.mockResolvedValue([]);
    await show();
    expect(
      screen.getByText(
        "You are not part of an organisation yet. Open the link in your invitation email, or ask to join one below."
      )
    ).toBeTruthy();
  });

  it("says when an organisation is suspended", async () => {
    listMyOrganisations.mockResolvedValue([
      membership({
        organisation: {
          id: "org_3",
          kind: "business",
          name: "Frozen Ltd",
          slug: "frozen",
          status: "suspended",
          verified_at: null,
        },
      }),
    ]);
    await show();
    expect(screen.getByText("This organisation is suspended.")).toBeTruthy();
  });

  it("shows only a fixed notice for a known code", async () => {
    listMyOrganisations.mockResolvedValue([]);
    await show({ notice: "joined" });
    expect(screen.getByRole("status").textContent).toBe(
      "You joined the organisation."
    );
  });

  it("ignores an unknown notice code", async () => {
    listMyOrganisations.mockResolvedValue([]);
    await show({ notice: "<script>" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  describe("rewards admin link", () => {
    it("is offered to an owner or admin of an organisation with rewards", async () => {
      canManageRewards.mockResolvedValue(true);
      listMyOrganisations.mockResolvedValue([
        membership(),
        membership({
          membership_id: "mem_2",
          organisation: {
            id: "org_2",
            kind: "business",
            name: "Admin Co",
            slug: "admin-co",
            status: "active",
            verified_at: null,
          },
          role: "admin",
        }),
      ]);
      await show();
      expect(canManageRewards).toHaveBeenCalledWith("access", "org_1");
      expect(rewardsLink("Spice Isle Tours")?.getAttribute("href")).toBe(
        "/organisations/org_1/rewards"
      );
      expect(rewardsLink("Admin Co")?.getAttribute("href")).toBe(
        "/organisations/org_2/rewards"
      );
    });

    it("is hidden for a plain member, without probing the API", async () => {
      listMyOrganisations.mockResolvedValue([membership({ role: "member" })]);
      await show();
      expect(rewardsLink("Spice Isle Tours")).toBeNull();
      expect(canManageRewards).not.toHaveBeenCalled();
    });

    it("is hidden when the organisation has no rewards entitlement", async () => {
      canManageRewards.mockResolvedValue(false);
      listMyOrganisations.mockResolvedValue([membership()]);
      await show();
      expect(rewardsLink("Spice Isle Tours")).toBeNull();
    });

    it("is hidden for a suspended organisation", async () => {
      listMyOrganisations.mockResolvedValue([
        membership({
          organisation: {
            id: "org_3",
            kind: "business",
            name: "Frozen Ltd",
            slug: "frozen",
            status: "suspended",
            verified_at: null,
          },
        }),
      ]);
      await show();
      expect(rewardsLink("Frozen Ltd")).toBeNull();
      expect(canManageRewards).not.toHaveBeenCalled();
    });
  });

  it("shows an administrator who asks to join, and a member nothing", async () => {
    listMyOrganisations.mockResolvedValue([
      membership(),
      membership({
        membership_id: "mem_2",
        role: "member",
        organisation: {
          id: "org_2",
          kind: "client",
          name: "Grenada Airports",
          slug: "gaa",
          status: "active",
          verified_at: null,
        },
      }),
    ]);
    listJoinRequestsTo.mockResolvedValue([
      {
        already_member: false,
        app_label: "Shopkeeper",
        created_at: "2027-01-05T12:00:00Z",
        email: "ana@example.com",
        full_name: "Ana Joseph",
        id: "jreq_0123456789abcdef01234567",
        user_id: "7f3c1c1e-0000-4000-8000-000000000001",
      },
    ]);
    await show();
    expect(listJoinRequestsTo.mock.calls).toEqual([["access", "org_1"]]);
    const ana = within(screen.getByTestId("Ana Joseph"));
    expect(ana.getByRole("button", { name: "Accept Ana Joseph" })).toBeTruthy();
    expect(
      ana.getByRole("button", { name: "Decline Ana Joseph" })
    ).toBeTruthy();
    expect(ana.getByText("ana@example.com")).toBeTruthy();
  });

  it("says that a staff app stays closed, and links to its set-up", async () => {
    listMyOrganisations.mockResolvedValue([
      membership(),
      membership({
        membership_id: "mem_2",
        role: "member",
        organisation: {
          id: "org_2",
          kind: "client",
          name: "Grenada Airports",
          slug: "gaa",
          status: "active",
          verified_at: null,
        },
      }),
    ]);
    listJoinRequestsTo.mockResolvedValue([
      {
        already_member: false,
        app_label: "Operations picture",
        staff_setup_note: "A GMS administrator must add a role.",
        staff_setup_url: "https://gms.example.com/users",
        created_at: "2027-01-05T12:00:00Z",
        email: "ana@example.com",
        full_name: "Ana Joseph",
        id: "jreq_0123456789abcdef01234567",
        user_id: "7f3c1c1e-0000-4000-8000-000000000001",
      },
    ]);
    await show();
    const ana = within(screen.getByTestId("Ana Joseph"));
    expect(ana.getByText(STAFF_STEP)).toBeTruthy();
    expect(
      ana.getByRole("link", { name: "Set it up in GMS Admin" })
    ).toHaveAttribute("href", "https://gms.example.com/users");
  });

  it("repeats my own request, and still opens when requests cannot be read", async () => {
    listMyOrganisations.mockResolvedValue([]);
    listMyJoinRequests.mockResolvedValue([
      {
        app_label: null,
        typed_name: "spice shop",
        created_at: "2027-01-05T12:00:00Z",
        id: "jreq_0123456789abcdef01234567",
        status: "pending",
      },
    ]);
    await show();
    const mine = within(screen.getByTestId("spice shop"));
    expect(mine.getByText("Waiting for an answer")).toBeTruthy();
    expect(
      mine.getByRole("button", { name: "Cancel the request to spice shop" })
    ).toBeTruthy();

    listMyJoinRequests.mockRejectedValue(new Error("down"));
    await show();
    expect(
      screen.getAllByRole("link", { name: "Ask to join an organisation" })
    ).toHaveLength(2);
  });
});
