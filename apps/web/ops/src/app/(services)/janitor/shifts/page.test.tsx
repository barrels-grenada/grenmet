import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialShiftBoard: vi.fn(),
  getJanitorialStaff: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  catalogue,
  managerAccess,
  shiftBoard,
  staffList,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorShiftsPage from "./page";

const NO_BUILDING_HERE = /No building is assigned to you at this airport/u;
const CANCEL_MARIA = /^Cancel Maria Joseph/u;

async function renderPage(
  params: Record<string, string>,
  access: Partial<typeof managerAccess> = {},
  buildings = catalogue.buildings
) {
  queries.getJanitorialAccess.mockResolvedValue({
    ...managerAccess,
    ...access,
  });
  queries.getJanitorialCatalogue.mockResolvedValue({ ...catalogue, buildings });
  queries.getJanitorialShiftBoard.mockResolvedValue(shiftBoard);
  queries.getJanitorialStaff.mockResolvedValue(staffList);
  const page = await JanitorShiftsPage({
    searchParams: Promise.resolve(params),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      {page as ReactNode}
    </QueryClientProvider>
  );
}

describe("JanitorShiftsPage", () => {
  it("loads the requested week from Monday to Sunday", async () => {
    await renderPage({ site: "GND", week: "2026-10-07" });

    expect(queries.getJanitorialShiftBoard).toHaveBeenCalledWith(
      "GND",
      "2026-10-05",
      "2026-10-11"
    );
    expect(screen.getByRole("link", { name: "Next week" })).toHaveAttribute(
      "href",
      "/janitor/shifts?site=GND&week=2026-10-12"
    );
  });

  it("says so at an airport where the reader has no building", async () => {
    await renderPage(
      { site: "GND", week: "2026-10-07" },
      { buildingIds: [9] },
      []
    );
    expect(screen.getByText(NO_BUILDING_HERE)).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Add zone" })
    ).not.toBeInTheDocument();
  });

  it("does not infer missing access from an empty board", async () => {
    queries.getJanitorialAccess.mockResolvedValueOnce(viewerAccess);
    queries.getJanitorialShiftBoard.mockResolvedValueOnce({
      assignments: [],
      patterns: [],
      zones: [],
    });
    await renderPage({});
    expect(
      screen.getByText("No zones yet, so there is no roster.")
    ).toBeVisible();
    expect(
      screen.getAllByText("Nothing to show for your buildings.")
    ).toHaveLength(2);
  });

  it("shows scheduled assignments in the week roster", async () => {
    await renderPage({ week: "2026-10-05" });

    expect(screen.getAllByText("Terminal restrooms").length).toBeGreaterThan(0);
    expect(screen.getAllByText("Maria Joseph").length).toBeGreaterThan(0);
    // The cancelled assignment on Tuesday is not shown.
    expect(screen.getAllByRole("button", { name: CANCEL_MARIA })).toHaveLength(
      1
    );
  });
});
