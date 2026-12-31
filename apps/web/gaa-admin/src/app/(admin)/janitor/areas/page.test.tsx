import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);

import {
  catalogue,
  managerAccess,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorAreasPage from "./page";

const renderPage = async (
  params: Record<string, string | string[] | undefined> = {},
  access = viewerAccess
) => {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  render(await JanitorAreasPage({ searchParams: Promise.resolve(params) }));
};

describe("JanitorAreasPage", () => {
  it("lists active areas with code, space type and APPA target", async () => {
    await renderPage();

    expect(screen.getByText("3 areas", { exact: false })).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Restrooms" })).toHaveAttribute(
      "href",
      "/janitor/areas/10"
    );
    expect(screen.getByText("GND-A0010")).toBeInTheDocument();
    expect(screen.getByText("×6")).toBeInTheDocument();
    expect(screen.getAllByText("APPA 1").length).toBeGreaterThan(0);
    expect(
      screen.getByText("+ Terrazzo Maintenance and Floor Care")
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Old Kiosk" })).toBeNull();
  });

  it("keeps the field labels with each area when rows stack", async () => {
    await renderPage();
    expect(screen.getByRole("table")).toHaveClass("@max-4xl:[&_tbody_tr]:grid");
    const row = screen.getByRole("link", { name: "Restrooms" }).closest("tr");
    expect(
      Array.from(
        row?.querySelectorAll("td > span + div") ?? [],
        (value) => value.previousElementSibling?.textContent
      )
    ).toEqual([
      "Code",
      "Area",
      "Building",
      "Section",
      "Space type",
      "Target",
      "Tasks/day",
      "Most frequent",
      "Cadence",
    ]);
  });

  it("says that no building is assigned when that is why nothing shows", async () => {
    await renderPage(
      { q: "nothing has this name" },
      { ...viewerAccess, buildingIds: [] }
    );
    expect(
      screen.getByText(
        "No building is assigned to you. Ask a Janitorial manager to give you a building on the Staff page."
      )
    ).toBeVisible();
  });

  it("filters by building and space type from the query string", async () => {
    await renderPage({ building: "3" });

    expect(screen.getByText("1 of 3 areas", { exact: false })).toBeVisible();
    expect(
      screen.getByRole("link", { name: "Whole building" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("link", { name: "Restrooms" })).toBeNull();
    expect(screen.getByRole("link", { name: "Clear" })).toHaveAttribute(
      "href",
      "/janitor/areas?site=GND"
    );
  });

  it("shows inactive areas when asked", async () => {
    await renderPage({ status: "all" });

    expect(screen.getByRole("link", { name: "Old Kiosk" })).toBeInTheDocument();
    expect(screen.getByText("Inactive")).toBeInTheDocument();
  });

  it("links to printable labels for the current filter", async () => {
    await renderPage({ building: "1" }, managerAccess);

    expect(
      screen.getByRole("link", { name: "Print QR labels" })
    ).toHaveAttribute("href", "/janitor/areas/labels?site=GND&building=1");
  });

  it("offers labels only to who may print them, and the programme to all", async () => {
    await renderPage();

    expect(screen.queryByRole("link", { name: "Print QR labels" })).toBeNull();
    expect(
      screen.getByRole("link", { name: "Programme figures" })
    ).toHaveAttribute("href", "/janitor/programme?site=GND");
  });

  it("says when nothing matches", async () => {
    await renderPage({ q: "runway" });

    expect(
      screen.getByText("No areas match these filters.")
    ).toBeInTheDocument();
  });
});
