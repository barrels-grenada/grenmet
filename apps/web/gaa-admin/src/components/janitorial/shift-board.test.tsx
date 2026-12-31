import { configureApiClient } from "@barrelsgd/api-client";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import {
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { HttpResponse, http } from "msw";
import { setupServer } from "msw/node";
import type { ComponentProps } from "react";
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from "vitest";

const router = vi.hoisted(() => ({ refresh: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => router }));

import {
  catalogue,
  shiftBoard,
  staffList,
} from "@/lib/janitorial/test-fixtures";
import { weekDays } from "@/lib/janitorial/week";
import { cellAssignments, ShiftBoard } from "./shift-board";

const NO_BUILDING_HERE = /No building is assigned to you at this airport/u;
const ASSIGN = /^Assign to/u;

const BASE = "http://localhost";
let received: unknown;
const server = setupServer();

beforeAll(() => {
  configureApiClient({ baseURL: BASE });
  server.listen({ onUnhandledRequest: "error" });
});
afterEach(() => server.resetHandlers());
afterAll(() => server.close());

function renderBoard(
  canManage = true,
  changes: Partial<ComponentProps<typeof ShiftBoard>> = {}
) {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <ShiftBoard
        assignments={shiftBoard.assignments}
        buildings={catalogue.buildings}
        canManage={canManage}
        days={weekDays("2026-10-05")}
        hasBuilding
        patterns={shiftBoard.patterns}
        siteId={1}
        staff={staffList.staff}
        zones={shiftBoard.zones}
        {...changes}
      />
    </QueryClientProvider>
  );
}

describe("cellAssignments", () => {
  it("keeps scheduled rows for the zone and day", () => {
    const { assignments, patterns } = shiftBoard;
    expect(
      cellAssignments(assignments, patterns, 4, "2026-10-05")
    ).toHaveLength(1);
    // Tuesday's only assignment was cancelled.
    expect(cellAssignments(assignments, patterns, 4, "2026-10-06")).toEqual([]);
  });
});

describe("ShiftBoard", () => {
  it("labels all seven days inside the zone and lets the name wrap", () => {
    renderBoard();
    const table = screen.getByRole("table");
    expect(table).toHaveClass("table-fixed", "@max-4xl:[&_tbody_tr]:grid");
    expect(table).not.toHaveClass("min-w-[56rem]");
    expect(
      Array.from(table.querySelectorAll("td time"), (date) => date.textContent)
    ).toEqual([
      "Mon 5 Oct",
      "Tue 6 Oct",
      "Wed 7 Oct",
      "Thu 8 Oct",
      "Fri 9 Oct",
      "Sat 10 Oct",
      "Sun 11 Oct",
    ]);
    const name = screen.getByText("Maria Joseph");
    expect(name).toHaveClass("wrap-anywhere");
    expect(name).not.toHaveClass("truncate");
  });

  it("gives every roster action a 44px touch target", () => {
    renderBoard();
    for (const name of [
      "Cancel Maria Joseph, Morning, Mon 5 Oct",
      "Assign to Terminal restrooms on Sun 11 Oct",
      "Edit Morning",
      "Edit Terminal restrooms",
    ]) {
      expect(screen.getByRole("button", { name })).toHaveClass(
        "any-pointer-coarse:size-11"
      );
    }
  });

  it("assigns a staff member to a zone and day", async () => {
    server.use(
      http.post(
        `${BASE}/api/v1/janitorial/shift-assignments`,
        async ({ request }) => {
          received = await request.json();
          return HttpResponse.json(shiftBoard.assignments[0], { status: 201 });
        }
      )
    );
    renderBoard();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Assign to Terminal restrooms on Wed 7 Oct",
      })
    );
    fireEvent.change(screen.getByLabelText("Shift"), {
      target: { value: "2" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Assign" }));

    await waitFor(() =>
      expect(received).toEqual({
        workDate: "2026-10-07",
        shiftPatternId: 2,
        staffId: staffList.staff[0]?.id,
        zoneId: 4,
        note: null,
      })
    );
    expect(router.refresh).toHaveBeenCalled();
  });

  it("locks the areas of a zone while it is being saved", async () => {
    let answer: () => void = () => undefined;
    const held = new Promise<void>((resolve) => {
      answer = resolve;
    });
    server.use(
      http.post(`${BASE}/api/v1/janitorial/zones`, async () => {
        await held;
        return HttpResponse.json(shiftBoard.zones[0], { status: 201 });
      })
    );
    renderBoard();
    fireEvent.click(screen.getByRole("button", { name: "Add zone" }));
    fireEvent.change(screen.getByLabelText("Name"), {
      target: { value: "Departures" },
    });
    const [area] = screen.getAllByRole("checkbox") as [HTMLElement];
    fireEvent.click(area);
    expect(area).toBeChecked();
    fireEvent.submit(area.closest("form") as HTMLFormElement);
    await waitFor(() => expect(area).toHaveAttribute("aria-disabled", "true"));
    fireEvent.click(area);
    expect(area).toBeChecked();
    answer();
    await waitFor(() => expect(screen.queryByRole("dialog")).toBeNull());
  });

  it("cancels an assignment with its revision", async () => {
    server.use(
      http.patch(
        `${BASE}/api/v1/janitorial/shift-assignments/:id`,
        async ({ request }) => {
          received = await request.json();
          return HttpResponse.json({
            ...shiftBoard.assignments[0],
            status: "cancelled",
          });
        }
      )
    );
    renderBoard();

    fireEvent.click(
      screen.getByRole("button", {
        name: "Cancel Maria Joseph, Morning, Mon 5 Oct",
      })
    );

    await waitFor(() =>
      expect(received).toMatchObject({
        status: "cancelled",
        expectedRevision: 1,
      })
    );
  });

  it("offers only who may get a new shift, and keeps the other names", () => {
    const [maria, kevin] = staffList.staff;
    renderBoard(true, {
      staff: [{ ...maria, canRoster: false }, kevin],
    } as Partial<ComponentProps<typeof ShiftBoard>>);
    expect(screen.getByText("Maria Joseph")).toBeInTheDocument();
    fireEvent.click(
      screen.getAllByRole("button", { name: ASSIGN })[0] as HTMLElement
    );
    const choice = screen.getByLabelText("Staff member");
    expect(
      within(choice)
        .getAllByRole("option")
        .map((option) => option.textContent)
    ).toEqual(["Kevin Paul"]);
  });

  it("says that no building is assigned, and offers nothing to add", () => {
    renderBoard(true, {
      assignments: [],
      buildings: [],
      hasBuilding: false,
      patterns: [],
      zones: [],
    });
    expect(screen.getByText(NO_BUILDING_HERE)).toBeInTheDocument();
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
  });

  it("is read-only without shift management", () => {
    renderBoard(false);

    expect(screen.queryByRole("button", { name: "Add shift" })).toBeNull();
    expect(screen.queryByRole("button", { name: ASSIGN })).toBeNull();
  });
});
