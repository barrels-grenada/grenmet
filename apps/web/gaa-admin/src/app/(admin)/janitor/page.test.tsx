import type { SupervisorProblem } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialProblems: vi.fn(),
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
  openProblem,
  viewerAccess,
  visitorProblem,
} from "@/lib/janitorial/test-fixtures";
import JanitorPage from "./page";

const RESTROOMS = /Restrooms/u;
const LAURISTON = /Lauriston/u;
const BROKEN = /^Something broken/u;

async function renderPage(
  params: Record<string, string> = {},
  access = managerAccess,
  problems: SupervisorProblem[] = []
) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialProblems.mockResolvedValue(problems);
  render(await JanitorPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
});

describe("JanitorPage (overview)", () => {
  it("summarises the active cleaning programme for MBIA by default", async () => {
    await renderPage();

    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith("GND");
    const figures = screen.getByRole("region", { name: "Programme figures" });
    // Restrooms 96/day + terrazzo 0.6/day + tower 1/day; the inactive kiosk is excluded.
    expect(within(figures).getByText("98")).toBeInTheDocument();
    expect(within(figures).getByText("3")).toBeInTheDocument();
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

  it("marks monitoring panels as waiting for field data", async () => {
    await renderPage();

    expect(screen.getByText("No check-ins yet")).toBeInTheDocument();
    expect(screen.getByText("No inspections yet")).toBeInTheDocument();
  });

  it("shows the new problems at this airport, each linked to its report", async () => {
    await renderPage({}, managerAccess, [
      openProblem,
      { ...visitorProblem, buildingId: 99, id: "another-airport" },
    ]);

    expect(
      screen.getByRole("heading", { name: "New problems, 1" })
    ).toBeInTheDocument();
    expect(screen.getByRole("link", { name: BROKEN })).toHaveAttribute(
      "href",
      `/janitor/problems?problem=${openProblem.id}`
    );
  });

  it("says that there is no new problem only when the list came back empty", async () => {
    await renderPage();
    expect(screen.getByText("No new problems.")).toBeInTheDocument();
  });

  it("asks for no reports and claims nothing for a viewer", async () => {
    await renderPage({}, viewerAccess);
    expect(queries.getJanitorialProblems).not.toHaveBeenCalled();
    expect(screen.queryByText("No new problems.")).toBeNull();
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
      await JanitorPage({ searchParams: Promise.resolve({}) });
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe("unavailable");
  });
});
