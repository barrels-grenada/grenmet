import type { RegisterObservationRead } from "@barrelsgd/api-client";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const mocks = vi.hoisted(() => ({
  list: vi.fn(),
  push: vi.fn(),
  replace: vi.fn(),
  reviewDay: vi.fn(),
  access: vi.fn(),
}));

// Stands for the client that names the account of the page (tested in account-changed.test.tsx).
vi.mock("@/lib/page-account-client", () => ({
  useAccountClient: () => "page-client",
}));
vi.mock("@barrelsgd/api-client", () => ({
  eregisterListRegisterObservations: mocks.list,
  eregisterReviewRegisterDay: mocks.reviewDay,
  useAuthGetEffectiveAccess: () => ({ data: mocks.access() }),
}));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: mocks.push, replace: mocks.replace }),
}));

import { IMPORT_NOTE_PREFIX, NO_FILTERS } from "./eregister-month";
import { MonthWorkbook } from "./eregister-month-view";

const DAY_14 = /^Wed 14 Oct/u;
const NO_REVIEW_ANSWER = /not certain that the day was reviewed/u;
const NO_HOURS_RECORDED = /0 of 24 hours recorded/u;
const ONE_HOUR_RECORDED = /1 of 24 hours recorded/u;
const REVIEW_NOTE = /note/iu;

function observation(
  overrides: Partial<RegisterObservationRead>
): RegisterObservationRead {
  return {
    actor_id: "u1",
    actor_name: "Observer One",
    body: { notes: `${IMPORT_NOTE_PREFIX}, row 2`, TT: "275" },
    coded: "AAXX 14164 78958",
    created_at: "2026-10-14T16:05:00Z",
    id: "o1",
    issues: [],
    kind: "SYNOP",
    observed_at: "2026-10-14T16:00:00Z",
    state: "historical",
    station_id: "78958",
    updated_at: "2026-10-14T16:05:00Z",
    ...overrides,
  } as RegisterObservationRead;
}

function listing(observations: RegisterObservationRead[]) {
  return {
    data: { observations, total: observations.length },
    response: new Response(null, { status: 200 }),
  };
}

describe("MonthWorkbook", () => {
  beforeEach(() => {
    mocks.list.mockReset();
    mocks.replace.mockReset();
    mocks.push.mockReset();
    mocks.reviewDay.mockReset();
    mocks.access.mockReturnValue({
      is_superuser: false,
      permission_keys: ["eregister.days.review"],
    });
  });

  it("loads the local month range and shows recorded and missing hours", async () => {
    mocks.list.mockResolvedValue(
      listing([
        observation({
          issues: [
            {
              code: "t",
              field: "",
              message: "Temperature looks high",
              severity: "warning",
            },
          ],
        }),
      ])
    );
    render(<MonthWorkbook filters={NO_FILTERS} month="2026-10" />);

    expect(await screen.findByText("Temperature looks high")).toBeTruthy();
    expect(mocks.list).toHaveBeenCalledWith(
      expect.objectContaining({
        query: expect.objectContaining({
          kind: "SYNOP",
          observed_from: "2026-10-01T04:00:00.000Z",
          observed_to: "2026-11-01T04:00:00.000Z",
          station_id: "78958",
        }),
      })
    );
    expect(screen.getAllByText("Not recorded")).toHaveLength(31 * 24 - 1);
    expect(screen.getByRole("status", { name: "" }).textContent).toContain(
      "1 of 744 hours recorded"
    );
  });

  it("makes the month table reachable by keyboard through its scroll area", async () => {
    mocks.list.mockResolvedValue(listing([]));
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );

    const area = await screen.findByRole("region", {
      name: "Hourly register scroll area",
    });
    const table = screen.getByRole("table");
    expect(area).toContainElement(table);
    expect(area).toHaveAttribute("tabindex", "0");
    expect(area).toHaveClass("focus-visible:ring-3");
    expect(table).not.toHaveAttribute("tabindex");
    area.focus();
    expect(area).toHaveFocus();
  });

  it("says when the account has no register access", async () => {
    mocks.list.mockResolvedValue({
      error: { detail: "Forbidden" },
      response: new Response(null, { status: 403 }),
    });
    render(<MonthWorkbook filters={NO_FILTERS} month="2026-10" />);
    expect((await screen.findByRole("alert")).textContent).toContain(
      "don't have access"
    );
  });

  it("puts a chosen day and filters in the URL", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    render(<MonthWorkbook filters={NO_FILTERS} month="2026-10" />);
    await screen.findAllByText("Not recorded");

    fireEvent.click(screen.getByRole("button", { name: DAY_14 }));
    expect(mocks.push).toHaveBeenLastCalledWith(
      "/wxproducts/hourly/month?month=2026-10&day=2026-10-14",
      { scroll: false }
    );

    fireEvent.change(screen.getByLabelText("State"), {
      target: { value: "historical" },
    });
    expect(mocks.replace).toHaveBeenLastCalledWith(
      "/wxproducts/hourly/month?month=2026-10&state=historical",
      { scroll: false }
    );
  });

  it("reviews a day and reports what was left alone", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    mocks.reviewDay.mockResolvedValue({
      data: { reviewed: 20, skipped_already: 1, skipped_own: 3 },
      response: new Response(null, { status: 200 }),
    });
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    expect(await screen.findAllByText("Not recorded")).toHaveLength(23);

    fireEvent.click(screen.getByRole("button", { name: "Review this day" }));
    await waitFor(() =>
      expect(mocks.reviewDay).toHaveBeenCalledWith(
        expect.objectContaining({
          body: {
            date: "2026-10-14",
            note: null,
            outcome: "reviewed",
            seen: [{ id: "o1", updated_at: "2026-10-14T16:05:00Z" }],
            station_id: "78958",
          },
        })
      )
    );
    expect(
      await screen.findByText(
        "20 records marked reviewed. 3 left for someone else: you recorded them. 1 already reviewed."
      )
    ).toBeTruthy();
  });

  it("frees the day review and keeps the note when no answer arrives", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    mocks.reviewDay.mockRejectedValue(new TypeError("Failed"));
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    await screen.findAllByText("Not recorded");
    const note = screen.getByRole("textbox", { name: REVIEW_NOTE });
    fireEvent.change(note, { target: { value: "Checked against the book" } });
    fireEvent.click(screen.getByRole("button", { name: "Review this day" }));

    expect(await screen.findByText(NO_REVIEW_ANSWER)).toBeTruthy();
    expect(note).toHaveValue("Checked against the book");
    expect(
      screen.getByRole("button", { name: "Review this day" })
    ).toBeEnabled();
  });

  it("keeps the note and the late failure of one day off the next", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    const held = Promise.withResolvers<never>();
    mocks.reviewDay.mockReturnValueOnce(held.promise);
    const view = render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    await screen.findAllByText("Not recorded");
    fireEvent.change(screen.getByRole("textbox", { name: REVIEW_NOTE }), {
      target: { value: "Checked against the book" },
    });
    fireEvent.click(screen.getByRole("button", { name: "Review this day" }));

    view.rerender(
      <MonthWorkbook day="2026-10-15" filters={NO_FILTERS} month="2026-10" />
    );
    await act(async () => held.reject(new TypeError("Failed")));

    expect(screen.queryByText(NO_REVIEW_ANSWER)).toBeNull();
    expect(screen.getByRole("textbox", { name: REVIEW_NOTE })).toHaveValue("");
    expect(
      screen.getByRole("button", { name: "Review this day" })
    ).toBeEnabled();
  });

  it.each(["succeeds", "fails"])(
    "keeps January's rows when the December review refresh %s late",
    async (outcome) => {
      const december = observation({
        id: "december",
        observed_at: "2027-01-01T00:00:00Z",
        updated_at: "2027-01-01T00:05:00Z",
      });
      const january = observation({
        id: "january",
        observed_at: "2027-01-01T04:00:00Z",
        updated_at: "2027-01-01T04:05:00Z",
      });
      const decemberRefresh =
        Promise.withResolvers<ReturnType<typeof listing>>();
      mocks.list
        .mockResolvedValueOnce(listing([december]))
        .mockReturnValueOnce(decemberRefresh.promise)
        .mockResolvedValue(listing([january]));
      mocks.reviewDay.mockResolvedValue({
        data: { reviewed: 1, skipped_already: 0, skipped_own: 0 },
        response: new Response(null, { status: 200 }),
      });
      const view = render(
        <MonthWorkbook day="2026-12-31" filters={NO_FILTERS} month="2026-12" />
      );
      fireEvent.click(
        await screen.findByRole("button", { name: "Review this day" })
      );
      await waitFor(() => expect(mocks.list).toHaveBeenCalledTimes(2));

      view.rerender(
        <MonthWorkbook day="2027-01-01" filters={NO_FILTERS} month="2027-01" />
      );
      await screen.findByText(ONE_HOUR_RECORDED);
      await act(() => {
        if (outcome === "succeeds") {
          decemberRefresh.resolve(listing([december]));
        } else {
          decemberRefresh.reject(new TypeError("December listing unavailable"));
        }
      });

      expect(screen.getByText(ONE_HOUR_RECORDED)).toBeInTheDocument();
      expect(screen.queryByRole("alert")).toBeNull();
      fireEvent.click(screen.getByRole("button", { name: "Review this day" }));
      await waitFor(() =>
        expect(mocks.reviewDay).toHaveBeenLastCalledWith(
          expect.objectContaining({
            body: expect.objectContaining({
              date: "2027-01-01",
              seen: [{ id: "january", updated_at: january.updated_at }],
            }),
          })
        )
      );
    }
  );

  it("refreshes the current workbook when a review saves after returning to its month", async () => {
    const december = observation({
      id: "december",
      observed_at: "2027-01-01T00:00:00Z",
    });
    const held = Promise.withResolvers();
    mocks.reviewDay.mockReturnValueOnce(held.promise);
    mocks.list
      .mockResolvedValueOnce(listing([december]))
      .mockResolvedValueOnce(listing([]))
      .mockResolvedValueOnce(listing([december]))
      .mockResolvedValue(
        listing([{ ...december, review_outcome: "reviewed" }])
      );

    const view = render(
      <MonthWorkbook day="2026-12-31" filters={NO_FILTERS} month="2026-12" />
    );
    fireEvent.click(
      await screen.findByRole("button", { name: "Review this day" })
    );
    const nextMonth = screen.getByRole("button", { name: "Next month" });
    nextMonth.focus();

    view.rerender(
      <MonthWorkbook day="2027-01-01" filters={NO_FILTERS} month="2027-01" />
    );
    await screen.findByText(NO_HOURS_RECORDED);
    const focusStayedOnMonthNavigation = document.activeElement === nextMonth;
    view.rerender(
      <MonthWorkbook day="2026-12-31" filters={NO_FILTERS} month="2026-12" />
    );
    await screen.findByText(ONE_HOUR_RECORDED);
    await act(() =>
      held.resolve({
        data: { reviewed: 1, skipped_already: 0, skipped_own: 0 },
      })
    );

    expect(await screen.findByRole("cell", { name: "Reviewed" })).toBeVisible();
    expect(focusStayedOnMonthNavigation).toBe(true);
  });

  it("hides the day review without eregister.days.review", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    mocks.access.mockReturnValue({
      is_superuser: false,
      permission_keys: ["eregister.observations.review"],
    });
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    await screen.findAllByText("Not recorded");
    expect(
      screen.queryByRole("button", { name: "Review this day" })
    ).toBeNull();
  });

  it("reports records saved since the day was opened", async () => {
    mocks.list.mockResolvedValue(listing([observation({})]));
    mocks.reviewDay.mockResolvedValue({
      data: {
        reviewed: 0,
        skipped_already: 0,
        skipped_changed: 2,
        skipped_own: 0,
      },
      response: new Response(null, { status: 200 }),
    });
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    await screen.findAllByText("Not recorded");
    fireEvent.click(screen.getByRole("button", { name: "Review this day" }));
    expect(
      await screen.findByText(
        "0 records marked reviewed. 2 saved since you opened the day, so not marked: reload the page and review again."
      )
    ).toBeTruthy();
  });

  it("needs a note before a day query", async () => {
    mocks.list.mockResolvedValue(listing([]));
    render(
      <MonthWorkbook day="2026-10-14" filters={NO_FILTERS} month="2026-10" />
    );
    fireEvent.click(await screen.findByLabelText("Query (needs a note)"));
    const button = screen.getByRole("button", { name: "Review this day" });
    expect((button as HTMLButtonElement).disabled).toBe(true);
    fireEvent.change(screen.getByLabelText("Note (required)"), {
      target: { value: "Pressure tendency looks wrong all morning" },
    });
    expect((button as HTMLButtonElement).disabled).toBe(false);
  });
});
