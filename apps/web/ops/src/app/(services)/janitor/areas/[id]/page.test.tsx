import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render, screen } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialAreaQr: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialShiftBoard: vi.fn(),
  getJanitorialShiftOverview: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
const navigation = vi.hoisted(() => ({
  notFound: vi.fn(() => {
    throw new Error("NEXT_NOT_FOUND");
  }),
  useRouter: () => ({ refresh: vi.fn() }),
}));
vi.mock("next/navigation", () => navigation);
// Server env is unavailable under jsdom.
vi.mock("@/lib/env", () => ({
  env: { JANITOR_APP_URL: "https://janitor.example.com" },
}));

import { qrMatrix } from "@/lib/janitorial/qr";
import {
  catalogue,
  managerAccess,
  overview,
  overviewArea,
  shiftBoard,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorAreaPage from "./page";

const SIGNED = "/a/v1.GND-A0010.c2lnbmF0dXJl";
const ANY_VISIT = /^\d+:\d\d\sam, Maria Joseph$/u;
const LATE_VISIT = /^8:10\sam, Maria Joseph$/u;
const VISIT = /^8:50\sam, Maria Joseph$/u;
const LATE = /^\d.* late$/u;

async function renderPage(
  id: string,
  access = viewerAccess,
  areas = [overviewArea],
  asked: Record<string, string> = {}
) {
  queries.getJanitorialAreaQr.mockResolvedValue({ path: SIGNED });
  queries.getJanitorialShiftBoard.mockResolvedValue(shiftBoard);
  queries.getJanitorialShiftOverview.mockResolvedValue(overview(areas));
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  const page = await JanitorAreaPage({
    params: Promise.resolve({ id }),
    searchParams: Promise.resolve(asked),
  });
  render(
    <QueryClientProvider client={new QueryClient()}>
      {page as ReactNode}
    </QueryClientProvider>
  );
}

beforeEach(() => {
  // Tuesday 9:48 am in Grenada.
  vi.useFakeTimers({ now: new Date("2027-01-12T13:48:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("JanitorAreaPage", () => {
  it("shows an area's tasks and service level", async () => {
    await renderPage("10");

    expect(
      screen.getByRole("heading", { level: 1, name: "Restrooms" })
    ).toBeInTheDocument();
    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith();
    expect(screen.getByText("Clean Mirrors")).toBeInTheDocument();
    expect(screen.getByText("Retired Task")).toBeInTheDocument();
    expect(screen.getByText("Restroom")).toBeInTheDocument();
    expect(screen.getByText("Orderly spotlessness")).toBeInTheDocument();
  });

  it("shows a supervisor the signed label, which the API accepts", async () => {
    await renderPage("10", managerAccess);

    const label = screen.getByRole("img", { name: "QR code for GND-A0010" });
    expect(label.querySelector("path")?.getAttribute("d")).toBe(
      qrMatrix(`https://janitor.example.com${SIGNED}`).path
    );
  });

  it("asks for no label when the reader may not print one", async () => {
    queries.getJanitorialAreaQr.mockClear();
    await renderPage("10");

    expect(queries.getJanitorialAreaQr).not.toHaveBeenCalled();
    expect(screen.queryByRole("heading", { name: "QR label" })).toBeNull();
  });

  it("says how the area stands now, whom to ask and what is open", async () => {
    await renderPage("10", managerAccess, [
      { ...overviewArea, openProblems: 2 },
    ]);

    expect(screen.getByText("18 min late")).toBeInTheDocument();
    expect(screen.getByText("Maria Joseph")).toBeInTheDocument();
    expect(screen.getByText(VISIT)).toBeInTheDocument();
    expect(screen.getByText("10 minutes, 1 photo")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "2 open problems" })
    ).toHaveAttribute("href", "/janitor/problems");
  });

  it("puts the shift card before the figures and the specification", async () => {
    await renderPage("10", managerAccess);

    const shift = screen.getByRole("heading", { name: "On this shift" });
    for (const later of [
      screen.getByRole("region", { name: "Area figures" }),
      screen.getByRole("heading", { name: "Cleaning tasks" }),
    ]) {
      expect(shift.compareDocumentPosition(later)).toBe(
        Node.DOCUMENT_POSITION_FOLLOWING
      );
    }
  });

  it("puts a visit that was sent late where it happened", async () => {
    const [visit] = overviewArea.visits;
    if (!visit) throw new Error("the area needs a visit");
    // Scanned at 8:10 am without signal, arrived after the 8:50 am visit.
    const late = {
      ...visit,
      completedAt: "2027-01-12T13:05:00Z",
      scannedAt: "2027-01-12T12:10:00Z",
      startedAt: "2027-01-12T13:05:00Z",
      visitId: "late",
    };
    await renderPage("10", viewerAccess, [
      { ...overviewArea, visits: [visit, late] },
    ]);

    expect(
      screen.getAllByText(ANY_VISIT).map((visited) => visited.textContent)
    ).toEqual([
      expect.stringMatching(VISIT),
      expect.stringMatching(LATE_VISIT),
    ]);
  });

  it("shows the shift in the address, and says when nobody came", async () => {
    await renderPage(
      "10",
      viewerAccess,
      [{ ...overviewArea, minutesLate: null, status: "missed", visits: [] }],
      { date: "2027-01-11", shift: "2" }
    );

    expect(queries.getJanitorialShiftOverview).toHaveBeenLastCalledWith({
      buildingId: 1,
      date: "2027-01-11",
      shiftPatternId: 2,
    });
    expect(screen.getByText("No visits on this shift.")).toBeInTheDocument();
  });

  it("claims nothing about an area that is not in the shift's answer", async () => {
    await renderPage("10", viewerAccess, []);

    expect(screen.queryByRole("heading", { name: "On this shift" })).toBeNull();
    expect(screen.queryByText(LATE)).toBeNull();
  });

  it("offers editing only to catalogue managers", async () => {
    await renderPage("10");
    expect(screen.queryByRole("button", { name: "Edit area" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add task" })).toBeNull();
  });

  it("shows edit controls to catalogue managers", async () => {
    await renderPage("10", managerAccess);
    expect(
      screen.getByRole("button", { name: "Edit area" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Edit Clean Mirrors" })
    ).toBeInTheDocument();
  });

  it("shows bundle items for areas covered by a bundle", async () => {
    await renderPage("11");

    expect(
      screen.getByText("Terrazzo Maintenance and Floor Care")
    ).toBeInTheDocument();
    expect(screen.getByText("Buff Terrazzo Floor")).toBeInTheDocument();
  });

  it.each(["999", "abc", "0"])("returns not found for id %s", async (id) => {
    let thrown: unknown;
    try {
      await renderPage(id);
    } catch (error) {
      thrown = error;
    }
    expect((thrown as Error).message).toBe("NEXT_NOT_FOUND");
  });
});
