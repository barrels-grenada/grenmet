import type {
  JanitorialOverviewArea,
  JanitorialShiftPattern,
  SupervisorProblem,
} from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialProblems: vi.fn(),
  getJanitorialShiftBoard: vi.fn(),
  getJanitorialShiftOverview: vi.fn(),
}));
vi.mock("@/db/janitorial/queries", () => queries);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ refresh: vi.fn() }),
}));

import {
  catalogue,
  managerAccess,
  noAccess,
  openProblem,
  overview,
  overviewArea,
  shiftBoard,
  viewerAccess,
  visitorProblem,
} from "@/lib/janitorial/test-fixtures";
import JanitorTodayPage from "./page";

const EVENING: JanitorialShiftPattern = {
  active: true,
  endsAt: "22:00",
  id: 3,
  name: "Evening",
  revision: 1,
  siteId: 1,
  startsAt: "14:00",
};
const RESTROOMS = /Restrooms/u;
const PUT_ON = /^Put a cleaner on/u;
const DONE_LINE = /of \d+ done/u;

const none = { assigned: [], minutesLate: null };
const quiet: JanitorialOverviewArea = {
  ...overviewArea,
  areaId: 11,
  areaName: "Reception Area",
  minutesLate: null,
  status: "done",
};

/** The terminal is late on its restrooms; nobody is set for the tower. */
function answer({
  buildingId,
  shiftPatternId,
}: {
  buildingId: number;
  shiftPatternId: number;
}) {
  const change = { buildingId, shiftPatternId };
  if (buildingId === 3)
    return overview(
      [
        {
          ...overviewArea,
          ...none,
          areaId: 20,
          areaName: "Whole building",
          status: "not_planned",
        },
      ],
      change
    );
  if (shiftPatternId === 2)
    return overview(
      [
        { ...quiet, status: "missed" },
        { ...quiet, areaId: 10 },
      ],
      change
    );
  if (shiftPatternId === 3)
    return overview([{ ...quiet, status: "due" }], change);
  return overview([overviewArea, quiet], change);
}

async function renderPage({
  access = managerAccess,
  params = {},
  patterns = [...shiftBoard.patterns, EVENING],
  problems = [],
  shifts = answer,
}: {
  access?: typeof managerAccess;
  params?: Record<string, string>;
  patterns?: JanitorialShiftPattern[];
  problems?: SupervisorProblem[];
  shifts?: typeof answer;
} = {}) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialProblems.mockResolvedValue(problems);
  queries.getJanitorialShiftBoard.mockResolvedValue({
    assignments: [],
    patterns,
  });
  queries.getJanitorialShiftOverview.mockImplementation(
    (asked: Parameters<typeof answer>[0]) => Promise.resolve(shifts(asked))
  );
  render(await JanitorTodayPage({ searchParams: Promise.resolve(params) }));
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date("2027-01-12T13:48:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("JanitorTodayPage", () => {
  it("asks for the last, the running and the next shift of every building", async () => {
    await renderPage();

    const asked = queries.getJanitorialShiftOverview.mock.calls.map(
      ([value]) => `${value.buildingId} ${value.shiftPatternId} ${value.date}`
    );
    expect(asked).toEqual([
      "1 2 2027-01-11",
      "1 1 2027-01-12",
      "1 3 2027-01-12",
      "3 2 2027-01-11",
      "3 1 2027-01-12",
      "3 3 2027-01-12",
    ]);
  });

  it("puts late areas first, with the place and how long they are late", async () => {
    await renderPage();

    const first = screen
      .getByRole("heading", { name: "Go here first" })
      .closest<HTMLElement>("[data-slot=card]");
    if (!first) throw new Error("no list of late areas");
    const link = within(first).getByRole("link", { name: RESTROOMS });
    expect(link).toHaveAttribute(
      "href",
      "/janitor/areas/10?date=2027-01-12&shift=1"
    );
    expect(link).toHaveTextContent("Air Terminal Building (ATB)");
    expect(link).toHaveTextContent("18 min late");
  });

  it("counts an area once when two shifts call it late", async () => {
    await renderPage({
      shifts: ({ buildingId, shiftPatternId }) =>
        overview(
          buildingId === 1
            ? [{ ...overviewArea, minutesLate: shiftPatternId * 10 }]
            : [],
          { buildingId, shiftPatternId }
        ),
    });

    const counts = screen.getByRole("region", { name: "Counts" });
    expect(counts).toHaveTextContent("Areas late1");
    expect(screen.getByText("30 min late")).toBeInTheDocument();
    expect(screen.queryByText("20 min late")).toBeNull();
  });

  it("says per building and shift what is done, late, missed and set", async () => {
    await renderPage();

    const terminal = screen
      .getByRole("link", { name: "Air Terminal Building (ATB)" })
      .closest("li");
    if (!terminal) throw new Error("no terminal");
    const shifts = within(terminal)
      .getAllByRole("heading", { level: 4 })
      .map((heading) =>
        (heading.parentElement?.textContent ?? "").replaceAll("\u00A0", " ")
      );
    expect(shifts[0]).toContain("Night, ended 6:00 am");
    expect(shifts[0]).toContain("1 of 2 done");
    expect(shifts[0]).toContain("Missed: Reception Area");
    expect(shifts[1]).toContain("Morning, now until 2:00 pm");
    expect(shifts[1]).toContain("Late: Restrooms");
    expect(shifts[1]).toContain("Maria Joseph");
    expect(shifts[2]).toContain("Evening, from 2:00 pm");
    expect(shifts[2]).toContain("1 cleaner set");
  });

  it("shows the gap of a building without a cleaner and the way to close it", async () => {
    await renderPage();

    const counts = screen.getByRole("region", { name: "Counts" });
    expect(counts).toHaveTextContent("Shifts without a cleaner2");
    expect(screen.getByText("No cleaner was set")).toBeInTheDocument();
    const [link] = screen.getAllByRole("link", { name: PUT_ON });
    expect(link).toHaveAttribute(
      "href",
      "/janitor/shifts?site=GND&week=2027-01-11"
    );
  });

  it("offers a viewer nothing they may not do, and reads no reports", async () => {
    await renderPage({ access: viewerAccess });

    expect(screen.queryByRole("link", { name: PUT_ON })).toBeNull();
    expect(queries.getJanitorialProblems).not.toHaveBeenCalled();
    expect(screen.queryByText("New problems")).toBeNull();
  });

  it("counts areas nobody has word from as not known, never as late", async () => {
    await renderPage({
      shifts: ({ buildingId, shiftPatternId }) =>
        overview([{ ...quiet, status: "unknown" }], {
          buildingId,
          shiftPatternId,
        }),
    });

    const counts = screen.getByRole("region", { name: "Counts" });
    expect(counts).toHaveTextContent("Areas late0");
    expect(counts).toHaveTextContent("6 not known");
    expect(screen.queryByText("On time")).toBeNull();
    expect(screen.queryByText("Go here first")).toBeNull();
  });

  it("shows new problems at this airport only, without those in hand", async () => {
    await renderPage({
      problems: [
        openProblem,
        { ...openProblem, handledSince: "2027-01-12T13:30:00Z", id: "in-hand" },
        { ...visitorProblem, buildingId: 99, id: "another-airport" },
      ],
    });

    expect(
      screen.getByRole("heading", { name: "New problems, 1" })
    ).toBeInTheDocument();
  });

  it("rules out no new problem when the list is only a part", async () => {
    await renderPage({
      problems: Array.from({ length: 200 }, (_, index) => ({
        ...openProblem,
        buildingId: 99,
        id: `another-airport-${index}`,
      })),
    });

    expect(screen.queryByText("No new problems.")).toBeNull();
    expect(
      screen.getByText("None among the newest reports.", { exact: false })
    ).toBeInTheDocument();
    expect(screen.getByText("0 or more")).toBeInTheDocument();
  });

  it("keeps the airport in the address", async () => {
    await renderPage({ params: { site: "cru" } });
    expect(queries.getJanitorialCatalogue).toHaveBeenCalledWith("CRU");
    expect(queries.getJanitorialShiftBoard).toHaveBeenCalledWith(
      "CRU",
      "2027-01-10",
      "2027-01-13"
    );
  });

  it("says what is missing before a day can be shown", async () => {
    await renderPage({ patterns: [] });
    expect(
      screen.getByRole("link", { name: "Add the first shift" })
    ).toBeInTheDocument();
    expect(screen.queryByText(DONE_LINE)).toBeNull();
    expect(screen.queryByRole("region", { name: "Counts" })).toBeNull();
  });

  it("claims nothing when one building cannot be read", async () => {
    await expect(
      renderPage({
        shifts: ({ buildingId, shiftPatternId }) => {
          if (buildingId === 3) throw new Error("unavailable");
          return answer({ buildingId, shiftPatternId });
        },
      })
    ).rejects.toThrow("unavailable");
  });

  it("explains the missing role", async () => {
    await renderPage({ access: noAccess });
    expect(
      screen.getByRole("heading", { name: "Janitor access needed" })
    ).toBeInTheDocument();
  });
});
