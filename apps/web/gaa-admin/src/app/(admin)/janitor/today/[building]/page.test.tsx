import type { JanitorialOverviewArea } from "@barrelsgd/api-client";
import { render, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getJanitorialAccess: vi.fn(),
  getJanitorialCatalogue: vi.fn(),
  getJanitorialShiftBoard: vi.fn(),
  getJanitorialShiftOverview: vi.fn(),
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
  noAccess,
  overview,
  overviewArea,
  shiftBoard,
  viewerAccess,
} from "@/lib/janitorial/test-fixtures";
import JanitorBuildingTodayPage from "./page";

const plain = { ...overviewArea, minutesLate: null };
const AREAS: JanitorialOverviewArea[] = [
  { ...plain, areaId: 1, areaName: "Hall", status: "done" },
  { ...overviewArea, areaId: 2, areaName: "Gate lounge", minutesLate: 8 },
  {
    ...plain,
    areaId: 3,
    areaName: "Loading bay",
    assigned: [],
    status: "not_planned",
  },
  { ...overviewArea, areaId: 4, areaName: "Washroom 2", openProblems: 1 },
  { ...plain, areaId: 5, areaName: "Office", status: "unknown" },
];
const EARLIER = /^Night, ended Tue 5 Jan, 6:00\sam\.$/u;
const LAST_SCAN = /Last scan: Reception Area, 9:38\sam/u;

async function renderPage({
  access = viewerAccess,
  areas = AREAS,
  building = "1",
  params = {},
  patterns = shiftBoard.patterns,
}: {
  access?: typeof viewerAccess;
  areas?: JanitorialOverviewArea[];
  building?: string;
  params?: Record<string, string>;
  patterns?: typeof shiftBoard.patterns;
} = {}) {
  queries.getJanitorialAccess.mockResolvedValue(access);
  queries.getJanitorialCatalogue.mockResolvedValue(catalogue);
  queries.getJanitorialShiftBoard.mockResolvedValue({
    assignments: [],
    patterns,
  });
  queries.getJanitorialShiftOverview.mockResolvedValue(overview(areas));
  render(
    await JanitorBuildingTodayPage({
      params: Promise.resolve({ building }),
      searchParams: Promise.resolve(params),
    })
  );
}

function group(title: string) {
  const card = screen
    .getByRole("heading", { name: title })
    .closest<HTMLElement>("[data-slot=card]");
  if (!card) throw new Error(`no group ${title}`);
  return within(card);
}

beforeEach(() => {
  vi.clearAllMocks();
  vi.useFakeTimers({ now: new Date("2027-01-12T13:48:00Z"), toFake: ["Date"] });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("JanitorBuildingTodayPage", () => {
  it("opens on the running shift, the longest late area first", async () => {
    await renderPage();

    expect(queries.getJanitorialShiftOverview).toHaveBeenCalledWith({
      buildingId: 1,
      date: "2027-01-12",
      shiftPatternId: 1,
    });
    expect(
      screen.getByRole("heading", { name: "1 of 4 areas done" })
    ).toBeInTheDocument();
    const [first, second] = group("Go here first, 2").getAllByRole("link");
    expect(first).toHaveTextContent("Washroom 2");
    expect(first).toHaveTextContent("1 open problem");
    expect(second).toHaveTextContent("Gate lounge");
  });

  it("keeps not known apart from late, and says why", async () => {
    await renderPage();
    const unknown = group("Not known, 1");
    expect(unknown.getByRole("link")).toHaveTextContent("Office");
    expect(
      unknown.getByText("The areas may be clean.", { exact: false })
    ).toBeInTheDocument();
    expect(group("Without a cleaner, 1").getByRole("link")).toHaveTextContent(
      "Loading bay"
    );
  });

  it("says who is on the shift and where each was last heard from", async () => {
    await renderPage();
    const people = group("On this shift");
    expect(people.getAllByRole("listitem")).toHaveLength(1);
    expect(people.getByText("Maria Joseph")).toBeInTheDocument();
    expect(people.getByText(LAST_SCAN)).toBeInTheDocument();
  });

  it("opens the shift in the address, also of an earlier day", async () => {
    await renderPage({ params: { date: "2027-01-04", shift: "2" } });
    expect(queries.getJanitorialShiftOverview).toHaveBeenCalledWith({
      buildingId: 1,
      date: "2027-01-04",
      shiftPatternId: 2,
    });
    expect(screen.getByText(EARLIER)).toBeInTheDocument();
  });

  it("speaks of areas to do before the shift starts", async () => {
    await renderPage({ params: { date: "2027-01-12", shift: "2" } });
    expect(
      screen.getByRole("heading", { name: "4 areas to do" })
    ).toBeInTheDocument();
  });

  it.each([
    ["an unknown shift", { date: "2027-01-04", shift: "77" }],
    ["a day that does not exist", { date: "2027-02-31", shift: "2" }],
    ["no day", { shift: "2" }],
  ])("falls back to the running shift for %s", async (_case, params) => {
    await renderPage({ params });
    expect(queries.getJanitorialShiftOverview).toHaveBeenCalledWith(
      expect.objectContaining({ date: "2027-01-12", shiftPatternId: 1 })
    );
  });

  it("says that nobody is set, instead of 0 of 0", async () => {
    await renderPage({
      areas: [{ ...plain, assigned: [], status: "not_planned" }],
    });
    expect(
      screen.getByRole("heading", { name: "Nobody is set for this shift" })
    ).toBeInTheDocument();
  });

  it("says that there are no shifts yet", async () => {
    await renderPage({ patterns: [] });
    expect(
      screen.getByText("No shifts are set up at this airport yet.")
    ).toBeInTheDocument();
    expect(queries.getJanitorialShiftOverview).not.toHaveBeenCalled();
  });

  it.each(["999", "abc", "0"])(
    "does not find building %s",
    async (building) => {
      await expect(renderPage({ building })).rejects.toThrow("NEXT_NOT_FOUND");
    }
  );

  it("explains the missing role", async () => {
    await renderPage({ access: noAccess });
    expect(
      screen.getByRole("heading", { name: "Janitor access needed" })
    ).toBeInTheDocument();
  });
});
