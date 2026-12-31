import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
const { notFound } = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
}));
vi.mock("next/navigation", () => ({ notFound }));

import {
  catalogue,
  managerAccess,
  noAccess,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorProgrammePage from "./page";

const RESTROOMS = /Restrooms/u;
const LAURISTON = /Lauriston/u;

async function renderPage(
  params: Record<string, string> = {},
  access = managerAccess
) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  render(await JanitorProgrammePage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("JanitorProgrammePage", () => {
  it("summarises the active cleaning programme for MBIA by default", async () => {
    await renderPage();

    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith("GND");
    const figures = screen.getByRole("region", { name: "Programme figures" });
    // Restrooms 96/day + terrazzo 0.6/day + tower 1/day; the inactive kiosk is excluded.
    expect(within(figures).getByText("98")).toBeInTheDocument();
    expect(within(figures).getByText("3")).toBeInTheDocument();
  });

  it("explains a missing building instead of reporting zero programme figures", async () => {
    queries.getJanitorialCatalogue.mockResolvedValueOnce({
      ...catalogue,
      buildings: [],
    });
    await renderPage(
      {},
      { ...viewerAccess, buildingIds: [], canManageStaff: true }
    );
    expect(
      screen.getByText(
        "No building is assigned to you. Ask a Janitorial manager to give you a building on the Staff page."
      )
    ).toBeVisible();
    expect(
      screen.queryByRole("region", { name: "Programme figures" })
    ).toBeNull();
    expect(screen.getByRole("tab", { name: LAURISTON })).toBeVisible();
  });

  it("does not say there are no grants if another site has buildings", async () => {
    queries.getJanitorialCatalogue.mockResolvedValueOnce({
      ...catalogue,
      buildings: [],
    });
    await renderPage({}, viewerAccess);
    expect(
      screen.getByText("Nothing to show for your buildings.")
    ).toBeVisible();
  });

  it("switches airport with the site parameter", async () => {
    await renderPage({ site: "cru" });

    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith("CRU");
    expect(screen.getByRole("tab", { name: LAURISTON })).toHaveAttribute(
      "aria-current",
      "page"
    );
  });

  it("links each building's workload into the filtered areas register", async () => {
    await renderPage();

    expect(
      screen.getByRole("link", { name: "Air Terminal Building (ATB)" })
    ).toHaveAttribute("href", "/janitor/areas?site=GND&building=1");
    expect(screen.getByRole("link", { name: RESTROOMS })).toHaveAttribute(
      "href",
      "/janitor/areas/10"
    );
  });

  it("explains the missing role instead of a 404", async () => {
    await renderPage({}, noAccess);
    expect(
      screen.getByRole("heading", { name: "Janitor access needed" })
    ).toBeInTheDocument();
    expect(notFound).not.toHaveBeenCalled();
  });

  it("lets API failures reach the admin error boundary", async () => {
    queries.getJanitorialAccess.mockImplementation(() =>
      Promise.reject(new Error("unavailable"))
    );
    let thrown: unknown;
    try {
      await JanitorProgrammePage({ searchParams: Promise.resolve({}) });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe("unavailable");
  });
});
