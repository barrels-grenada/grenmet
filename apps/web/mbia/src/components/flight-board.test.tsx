import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";
import { FlightBoard } from "@/components/flight-board";
import type { Flight } from "@/lib/flights";

const DEPARTURES_RE = /departures/iu;
const CARRIACOU_RE = /carriacou/iu;
const SAMPLE_RE = /sample data/iu;
const RECENT_RE = /recent movements.*not a live board/iu;
const NO_ARRIVALS_RE = /no arrivals listed/iu;
const ARRIVALS_RE = /arrivals/iu;

const FLIGHTS: Flight[] = [
  {
    airline: "American Airlines",
    flightNumber: "AA 1509",
    city: "Miami",
    cityCode: "MIA",
    airport: "GND",
    board: "arrivals",
    scheduled: "13:25",
    status: "on-time",
  },
  {
    airline: "JetBlue",
    flightNumber: "B6 1862",
    city: "New York–JFK",
    cityCode: "JFK",
    airport: "GND",
    board: "departures",
    scheduled: "15:20",
    status: "delayed",
  },
  {
    airline: "SVG Air",
    flightNumber: "SVD 211",
    city: "Grenada",
    cityCode: "GND",
    airport: "CRU",
    board: "arrivals",
    scheduled: "09:15",
    status: "landed",
  },
];

describe("FlightBoard", () => {
  it("shows arrivals for MBIA by default", () => {
    render(<FlightBoard flights={FLIGHTS} />);
    expect(screen.getByText("AA 1509")).toBeInTheDocument();
    expect(screen.queryByText("B6 1862")).not.toBeInTheDocument();
  });

  it("switches to departures", async () => {
    const user = userEvent.setup();
    render(<FlightBoard flights={FLIGHTS} />);
    await user.click(screen.getByRole("button", { name: DEPARTURES_RE }));
    expect(screen.getByText("B6 1862")).toBeInTheDocument();
    expect(screen.queryByText("AA 1509")).not.toBeInTheDocument();
  });

  it("says which board and which airport are chosen", async () => {
    const user = userEvent.setup();
    render(<FlightBoard flights={FLIGHTS} />);
    const departures = screen.getByRole("button", { name: DEPARTURES_RE });
    const carriacou = screen.getByRole("button", { name: CARRIACOU_RE });
    expect(departures).toHaveAttribute("aria-pressed", "false");
    expect(carriacou).toHaveAttribute("aria-pressed", "false");
    await user.click(departures);
    await user.click(carriacou);
    expect(departures).toHaveAttribute("aria-pressed", "true");
    expect(carriacou).toHaveAttribute("aria-pressed", "true");
  });

  it("switches airports to Carriacou", async () => {
    const user = userEvent.setup();
    render(<FlightBoard flights={FLIGHTS} />);
    await user.click(screen.getByRole("button", { name: CARRIACOU_RE }));
    expect(screen.getByText("SVD 211")).toBeInTheDocument();
  });

  it("hides the airport toggle in compact mode", () => {
    render(<FlightBoard compact flights={FLIGHTS} />);
    expect(
      screen.queryByRole("button", { name: CARRIACOU_RE })
    ).not.toBeInTheDocument();
  });

  it("shows an empty state when no flights match", () => {
    render(<FlightBoard flights={[]} />);
    expect(screen.getByText(NO_ARRIVALS_RE)).toBeInTheDocument();
  });

  it("labels the default board as sample data", () => {
    render(<FlightBoard flights={FLIGHTS} />);
    expect(screen.getByText(SAMPLE_RE)).toBeInTheDocument();
  });

  it("says plainly that the sample schedule is not live flights", () => {
    render(<FlightBoard flights={FLIGHTS} />);
    expect(
      screen.getByText("Sample schedule, not live flights.")
    ).toBeInTheDocument();
  });

  it("does not call provider data a sample schedule", () => {
    render(<FlightBoard flights={FLIGHTS} source="opensky" />);
    expect(
      screen.queryByText("Sample schedule, not live flights.")
    ).not.toBeInTheDocument();
  });

  it("keeps the status visible on phones and scrolls inside its own box", () => {
    render(<FlightBoard flights={FLIGHTS} />);
    const inline = screen.getByTestId("status-inline");
    expect(inline).toHaveTextContent("On time");
    expect(inline.className).toContain("sm:hidden");
    const scroller = screen.getByTestId("flight-table-scroll");
    expect(scroller.className).toContain("overflow-x-auto");
  });

  it("puts a prominent sample caption above the board and keeps the board", () => {
    render(<FlightBoard flights={FLIGHTS} />);
    const caption = screen.getByTestId("sample-board-caption");
    expect(caption).toHaveTextContent(
      "Sample board, not live flights. Do not plan travel from these times."
    );
    expect(caption.getAttribute("role")).toBeNull();
    const board = screen.getByRole("region", { name: ARRIVALS_RE });
    expect(caption.nextElementSibling).toBe(board);
    expect(screen.getByText("AA 1509")).toBeInTheDocument();
  });

  it("shows no sample caption for provider data", () => {
    render(<FlightBoard flights={FLIGHTS} source="opensky" />);
    expect(
      screen.queryByTestId("sample-board-caption")
    ).not.toBeInTheDocument();
  });

  it("labels provider data as recent movements, not sample or live", () => {
    render(
      <FlightBoard
        fetchedAt="2026-10-18T12:00:00Z"
        flights={FLIGHTS}
        source="opensky"
      />
    );
    expect(screen.getByText(RECENT_RE)).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_RE)).not.toBeInTheDocument();
  });
});
