import { fireEvent, render, screen, within } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));

import { boardSections } from "@/lib/desk/board";
import type { BoardSection } from "@/lib/desk/board-filter";
import { deskAlert, deskInfo } from "@/test/desk-alert.fixture";
import { AlertBoardFilter } from "./alert-board-filter";

const DRAFT = deskAlert({
  id: "aaaaaaaa-2222-4333-8444-555555555555",
  identifier: "gms-rain-001",
  info: [deskInfo({ headline: "Heavy rain for St Mark" })],
});
const LIVE = deskAlert({
  id: "bbbbbbbb-2222-4333-8444-555555555555",
  identifier: "gms-wind-002",
  info: [deskInfo({ headline: "Strong wind for St David" })],
  lifecycle_state: "PUBLISHED",
});

function board(
  overrides: Partial<Record<string, BoardSection["alerts"]>> = {}
): BoardSection[] {
  return [
    {
      alerts: overrides.DRAFT ?? [DRAFT],
      empty: "No drafts.",
      state: "DRAFT",
      title: "Drafts",
    },
    {
      alerts: overrides.SUBMITTED ?? [],
      empty: "Nothing is waiting for approval.",
      state: "SUBMITTED",
      title: "Awaiting approval",
    },
    {
      alerts: overrides.APPROVED ?? [],
      empty: "Nothing approved and waiting.",
      state: "APPROVED",
      title: "Approved",
    },
    {
      alerts: overrides.PUBLISHED ?? [LIVE],
      empty: "No published alerts are in force.",
      state: "PUBLISHED",
      title: "In effect",
    },
  ];
}

const STARTS_AT = "2026-12-24T19:00:00Z";
const NOT_YET = /Not in effect now. Starts/u;
const SHOW_ALL = /Show every stage/u;
const SEARCH = /Search headline or identifier/u;

describe("AlertBoardFilter", () => {
  it("says on the card that a published warning is still to start", () => {
    const sections = board().map((section) =>
      section.state === "PUBLISHED"
        ? { ...section, marks: { [LIVE.id]: { startsAt: STARTS_AT } } }
        : section
    );
    render(<AlertBoardFilter sections={sections} />);
    expect(screen.getByText(NOT_YET)).toHaveTextContent("15:00");
  });

  it("shows a Cancel message that waits for review under Review pending", () => {
    const warning = deskAlert({
      id: "cccccccc-2222-4333-8444-555555555555",
      identifier: "gms-surf-003",
      lifecycle_state: "CANCELLED",
    });
    const cancel = deskAlert({
      id: "dddddddd-2222-4333-8444-555555555555",
      identifier: "gms-surf-004",
      info: [],
      lifecycle_state: "PUBLISHED",
      msg_type: "Cancel",
      references: [{ identifier: "gms-surf-003" }] as never,
      review_pending: true,
      self_approved: true,
    });
    const sections = boardSections(
      [[[]], [[]], [[]], [[cancel]], [[], [warning]]],
      Date.parse("2026-12-22T12:00:00Z")
    );
    render(<AlertBoardFilter reviewPendingTotal={1} sections={sections} />);
    fireEvent.click(screen.getByRole("button", { name: "Review pending (1)" }));
    expect(
      screen.getByRole("link", { name: "Cancel message awaiting review" })
    ).toHaveAttribute("href", `/desk/alerts/${cancel.id}`);
  });

  it("shows every stage, empty ones too, under All", () => {
    render(<AlertBoardFilter sections={board()} />);
    expect(
      screen.getByRole("heading", { name: "Drafts (1)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("heading", { name: "Awaiting approval (0)" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("Nothing is waiting for approval.")
    ).toBeInTheDocument();
  });

  it("shows how many alerts each stage holds on its chip", () => {
    render(<AlertBoardFilter sections={board()} />);
    expect(
      screen.getByRole("button", { name: "Drafts (1)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "In effect (1)" })
    ).toBeInTheDocument();
    expect(
      screen.getByRole("button", { name: "Awaiting approval (0)" })
    ).toBeInTheDocument();
  });

  it("makes every filter chip at least 44px tall", () => {
    render(<AlertBoardFilter sections={board()} />);
    const chips = within(
      screen.getByRole("group", { name: "Filter by stage" })
    ).getAllByRole("button");
    expect(chips.length).toBeGreaterThanOrEqual(5);
    for (const chip of chips) {
      expect(chip.classList.contains("h-11")).toBe(true);
      expect(chip.classList.contains("min-h-11")).toBe(true);
    }
  });

  it("narrows to one stage when its chip is chosen, and says so", () => {
    render(<AlertBoardFilter sections={board()} />);
    fireEvent.click(screen.getByRole("button", { name: "Drafts (1)" }));
    expect(
      screen.getByRole("heading", { name: "Drafts (1)" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("heading", { name: "In effect (1)" })).toBeNull();
    expect(screen.getByRole("status")).toHaveTextContent(
      "Showing Drafts only."
    );
    expect(screen.getByRole("button", { name: "Drafts (1)" })).toHaveAttribute(
      "aria-pressed",
      "true"
    );
  });

  it("restores every stage from the show-all link", () => {
    render(<AlertBoardFilter sections={board()} />);
    fireEvent.click(screen.getByRole("button", { name: "Drafts (1)" }));
    fireEvent.click(screen.getByRole("button", { name: SHOW_ALL }));
    expect(
      screen.getByRole("heading", { name: "In effect (1)" })
    ).toBeInTheDocument();
  });

  it("searches headlines and identifiers and keeps each stage heading", () => {
    render(<AlertBoardFilter sections={board()} />);
    fireEvent.change(screen.getByLabelText(SEARCH), {
      target: { value: "wind" },
    });
    expect(screen.getByText("Strong wind for St David")).toBeInTheDocument();
    expect(screen.queryByText("Heavy rain for St Mark")).toBeNull();
    expect(
      screen.getByRole("heading", { name: "Drafts (0)" })
    ).toBeInTheDocument();
    expect(
      screen.getByText("No alerts in this stage match the search.")
    ).toBeInTheDocument();
  });

  it("says a stage is empty when there is nothing to search", () => {
    render(<AlertBoardFilter sections={board({ DRAFT: [] })} />);
    expect(screen.getByText("No drafts.")).toBeInTheDocument();
  });

  it("keeps the empty message for a stage with nothing in it", () => {
    render(<AlertBoardFilter sections={board({ DRAFT: [] })} />);
    fireEvent.change(screen.getByLabelText(SEARCH), {
      target: { value: "rain" },
    });
    expect(screen.getByText("No drafts.")).toBeInTheDocument();
  });

  it("says on a card what has happened to it", () => {
    const stale = deskAlert({
      id: "id-stale",
      info: [deskInfo({ headline: "Yesterday's rain" })],
    });
    const gone = deskAlert({
      id: "id-gone",
      info: [deskInfo({ headline: "Withdrawn swell" })],
      lifecycle_state: "CANCELLED",
    });
    const lone = deskAlert({
      id: "id-lone",
      info: [],
      lifecycle_state: "PUBLISHED",
      msg_type: "Cancel",
    });
    render(
      <AlertBoardFilter
        sections={[
          {
            alerts: [stale],
            empty: "No drafts.",
            marks: { "id-stale": { expired: true } },
            state: "DRAFT",
            title: "Drafts",
          },
          {
            alerts: [gone, lone],
            empty: "Nothing has ended recently.",
            marks: {
              "id-gone": {
                cancelled: {
                  at: "2026-12-21T14:00:00Z",
                  messageId: "id-message",
                },
              },
              "id-lone": { loneCancel: true },
            },
            state: "EXPIRED",
            title: "Ended",
          },
        ]}
      />
    );
    expect(screen.getByText("Expired, not published")).toBeInTheDocument();
    expect(
      screen.getByText("Cancelled 21 Dec 2026, 10:00 AST")
    ).toBeInTheDocument();
    expect(
      screen.getByRole("link", { name: "Cancel message" })
    ).toHaveAttribute("href", "/desk/alerts/id-message");
    expect(
      screen.getByRole("link", { name: "Cancel message without its warning" })
    ).toHaveAttribute("href", "/desk/alerts/id-lone");
    expect(
      screen.getByText("No ended warning on this board matches it.")
    ).toBeInTheDocument();
  });
});
