import { render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const queries = vi.hoisted(() => ({
  getRunBoard: vi.fn(),
  getTransportAccess: vi.fn(),
}));
const shown = vi.hoisted(() => vi.fn());
vi.mock("@/db/transport/queries", () => queries);
vi.mock("next/navigation", () => ({
  notFound: () => {
    throw new Error("NEXT_NOT_FOUND");
  },
}));
// The board has its own tests; here only what the page asks for counts.
vi.mock("@/components/bus/run-board", () => ({
  BusRunBoard: (props: unknown) => {
    shown(props);
    return <p>The board</p>;
  },
}));

import { at, board, DAY } from "@/components/bus/run-fixtures";
import { staffAccess, viewerAccess } from "@/components/bus/test-fixtures";
import BusPage from "./page";
import BusRunPage from "./runs/[day]/[tripId]/page";

const first = { board: board([]), checkedAt: 1 };

async function failure(load: () => Promise<unknown>): Promise<string> {
  try {
    await load();
  } catch (error) {
    return (error as Error).message;
  }
  return "";
}

const open = (day?: string) =>
  BusPage({ searchParams: Promise.resolve({ day }) });
const openRun = (day: string, tripId: string) =>
  BusRunPage({ params: Promise.resolve({ day, tripId }) });

beforeEach(() => {
  vi.useFakeTimers({ now: Date.parse(at("23:59")), toFake: ["Date"] });
  shown.mockClear();
  queries.getRunBoard.mockClear();
  queries.getTransportAccess.mockResolvedValue(viewerAccess);
  queries.getRunBoard.mockResolvedValue(first);
});
afterEach(() => {
  vi.useRealTimers();
});

describe("BusPage", () => {
  it.each([
    ["no day", undefined],
    ["today in Grenada, already tomorrow in UTC", DAY],
    ["a day that does not exist", "2027-02-30"],
  ])("shows today for %s", async (_name, day) => {
    render((await open(day)) as ReactElement);
    expect(queries.getRunBoard).toHaveBeenCalledWith(null);
    expect(shown).toHaveBeenCalledWith(
      expect.objectContaining({ day: null, first })
    );
  });

  it("shows another day from the address", async () => {
    render((await open("2027-01-13")) as ReactElement);
    expect(queries.getRunBoard).toHaveBeenCalledWith("2027-01-13");
  });

  it("tells staff without a transport role where the timetable is", async () => {
    queries.getTransportAccess.mockResolvedValue(staffAccess);
    render((await open()) as ReactElement);
    expect(screen.getByText("Bus portal access needed")).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "View the timetable" })
    ).toHaveAttribute("href", "/bus/timetable");
    expect(queries.getRunBoard).not.toHaveBeenCalled();
  });

  it("lets a failed first load reach the admin error page", async () => {
    queries.getRunBoard.mockRejectedValue(new Error("unavailable"));
    expect(await failure(() => open())).toBe("unavailable");
  });
});

describe("BusRunPage", () => {
  it.each([
    ["yesterday", "1"],
    [DAY, "0"],
    [DAY, "first"],
  ])("refuses the address %s, %s", async (day, tripId) => {
    expect(await failure(() => openRun(day, tripId))).toBe("NEXT_NOT_FOUND");
    expect(queries.getRunBoard).not.toHaveBeenCalled();
  });

  it("reads nothing for staff without a transport role", async () => {
    queries.getTransportAccess.mockResolvedValue(staffAccess);
    render((await openRun(DAY, "1")) as ReactElement);
    expect(screen.getByText("Bus portal access needed")).toBeInTheDocument();
    expect(queries.getRunBoard).not.toHaveBeenCalled();
  });
});
