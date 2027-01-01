import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { fireEvent, render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialGrants: vi.fn(),
  getJanitorialStaff: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
vi.mock("@/lib/auth-config", () => ({
  getAuthAppUrl: () => "https://auth.example.com",
}));
const revokeGrant = vi.hoisted(() => vi.fn());
vi.mock("@/components/janitorial/api", async (original) => ({
  ...(await original<object>()),
  revokeGrant,
}));
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  catalogue,
  grants,
  managerAccess,
  staffList,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorStaffPage from "./page";

const HISTORY =
  "This list shows people with shifts in your buildings, including past and cancelled shifts.";
const scopedList = {
  ...staffList,
  staff: staffList.staff.map((member) => ({
    ...member,
    badgeNo: null,
    email: null,
    canRoster: false,
  })),
};

async function renderPage(access = managerAccess) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialGrants.mockResolvedValue(grants);
  queries.getJanitorialStaff.mockResolvedValue(staffList);
  const page = await JanitorStaffPage();
  render(
    <QueryClientProvider client={new QueryClient()}>
      {page as ReactNode}
    </QueryClientProvider>
  );
}

describe("JanitorStaffPage", () => {
  it("shows the contractor, staff and building access to managers", async () => {
    await renderPage();

    expect(screen.getAllByText("CleanCo Ltd").length).toBeGreaterThan(0);
    expect(screen.getByText("Maria Joseph")).toBeInTheDocument();
    expect(screen.getByText("Login disabled")).toBeInTheDocument();
    expect(screen.getByText("Sam Supervisor")).toBeInTheDocument();
    expect(
      screen.getByRole("button", {
        name: "Remove Control Tower from Sam Supervisor",
      })
    ).toBeInTheDocument();
  });

  it("explains past and cancelled shifts only for a building viewer on the scoped directory", async () => {
    queries.getJanitorialStaff.mockResolvedValueOnce(scopedList);
    await renderPage(viewerAccess);
    expect(screen.getByText(HISTORY)).toBeVisible();
  });

  it.each([
    managerAccess,
    { ...viewerAccess, canManageShifts: true },
    { ...viewerAccess, canManageStaff: true },
  ])("omits the history claim for a broader list", async (access) => {
    queries.getJanitorialStaff.mockResolvedValueOnce(scopedList);
    await renderPage(access);
    expect(screen.queryByText(HISTORY)).toBeNull();
  });

  it("does not describe the old full directory as limited to shifts", async () => {
    queries.getJanitorialStaff.mockResolvedValueOnce({
      ...staffList,
      staff: staffList.staff.map((member) => ({
        ...member,
        canRoster: undefined,
      })),
    });
    await renderPage(viewerAccess);
    expect(screen.queryByText(HISTORY)).toBeNull();
  });

  it("explains an empty directory when the viewer has no building", async () => {
    queries.getJanitorialStaff.mockResolvedValueOnce({
      contractors: [],
      staff: [],
    });
    await renderPage({ ...viewerAccess, buildingIds: [] });
    expect(
      screen.getAllByText(
        "No building is assigned to you. Ask a Janitorial manager to give you a building on the Staff page."
      )
    ).toHaveLength(2);
    expect(screen.queryByText("No contractor registered yet.")).toBeNull();
  });

  it("uses neutral wording when the viewer has buildings but no results", async () => {
    queries.getJanitorialStaff.mockResolvedValueOnce({
      contractors: [],
      staff: [],
    });
    await renderPage(viewerAccess);
    expect(
      screen.getAllByText("Nothing to show for your buildings.")
    ).toHaveLength(2);
  });

  it("links to account security when two-step sign-in is not set up", async () => {
    revokeGrant.mockRejectedValue({
      status: 403,
      data: { detail: "Set up two-step verification and save recovery codes" },
    });
    await renderPage();
    fireEvent.click(
      screen.getByRole("button", {
        name: "Remove Control Tower from Sam Supervisor",
      })
    );

    expect(
      await screen.findByRole("link", { name: "Open account security" })
    ).toHaveAttribute("href", "https://auth.example.com/security");
  });

  it("is read-only and skips grants for viewers", async () => {
    await renderPage(viewerAccess);

    expect(queries.getJanitorialGrants).not.toHaveBeenCalled();
    expect(screen.queryByText("Building access")).toBeNull();
    expect(
      screen.queryByRole("button", { name: "Add staff member" })
    ).toBeNull();
  });
});
