import { AuthApiError } from "@barrelsgd/auth";
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ listJoinRequests: vi.fn() }));
const report = vi.hoisted(() => ({ reportError: vi.fn() }));
vi.mock("@/lib/api", () => api);
vi.mock("@/lib/report-error", () => report);
vi.mock("@/app/(console)/organisations/join-request-actions", () => ({
  answerJoinRequestAction: vi.fn(),
}));

const { JoinRequestsSection } = await import("./join-requests-section");

const NO_MATCH = /spice shop.*matches no verified organisation/u;
const ACCEPT = /Accept/u;
const STAYS_CLOSED = /Accepting does not open Barrels HR/u;
const DECLINE = /Decline/u;

const request = {
  already_member: false,
  app_label: "Shopkeeper",
  typed_name: "spice shop",
  created_at: "2027-01-05T12:00:00Z",
  email: "ana@example.com",
  full_name: "Ana Joseph",
  id: "jreq_0123456789abcdef01234567",
  organisation: { id: "org_1", name: "Spice Shop" },
  user_id: "7f3c1c1e-0000-4000-8000-000000000001",
};

async function show(isSuperuser = true) {
  return render(await JoinRequestsSection({ accessToken: "tok", isSuperuser }));
}

describe("JoinRequestsSection", () => {
  beforeEach(() => {
    vi.resetAllMocks();
  });

  it("shows who asks, for what, with both answers", async () => {
    api.listJoinRequests.mockResolvedValue([request]);
    await show();
    expect(screen.getByText("Ana Joseph")).toBeVisible();
    expect(screen.getByRole("link", { name: "Spice Shop" })).toHaveAttribute(
      "href",
      "/organisations/org_1"
    );
    expect(
      screen.getByRole("button", { name: "Accept Ana Joseph" })
    ).toBeVisible();
    expect(
      screen.getByRole("button", { name: "Decline Ana Joseph" })
    ).toBeVisible();
  });

  it("says that a staff app stays closed, and where to set it up", async () => {
    api.listJoinRequests.mockResolvedValue([
      {
        ...request,
        app_label: "Barrels HR",
        staff_setup_note: "A GMS administrator must add a role.",
        staff_setup_url: "https://gms.example.com/users",
      },
    ]);
    await show();
    expect(screen.getByText(STAYS_CLOSED)).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Set it up in GMS Admin" })
    ).toHaveAttribute("href", "https://gms.example.com/users");
  });

  it("can only decline a name that matched nothing", async () => {
    api.listJoinRequests.mockResolvedValue([
      {
        ...request,
        organisation: null,
        staff_setup_note: "A GMS administrator must add a role.",
        staff_setup_url: "https://gms.example.com/users",
      },
    ]);
    await show();
    expect(screen.getByText(NO_MATCH)).toBeVisible();
    expect(screen.queryByRole("button", { name: ACCEPT })).toBeNull();
    expect(screen.getByRole("button", { name: DECLINE })).toBeVisible();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("gives a reader no buttons and no link", async () => {
    api.listJoinRequests.mockResolvedValue([request]);
    await show(false);
    expect(screen.getByText("Ana Joseph")).toBeVisible();
    expect(screen.queryByRole("button")).toBeNull();
    expect(screen.queryByRole("link")).toBeNull();
  });

  it("draws nothing when nobody waits, and says so when it cannot load", async () => {
    api.listJoinRequests.mockResolvedValue([]);
    const { container, unmount } = await show();
    expect(container).toBeEmptyDOMElement();
    unmount();
    api.listJoinRequests.mockRejectedValue(new AuthApiError(500, "boom"));
    await show();
    expect(screen.getByRole("alert")).toHaveTextContent("could not be loaded");
    expect(report.reportError).toHaveBeenCalledOnce();
  });
});
