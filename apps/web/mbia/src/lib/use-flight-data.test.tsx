import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlightBand } from "@/components/flight-band";
import { FlightsPageContent } from "@/components/flights-page-content";
import { AIRLINES, flightStatusPage } from "@/lib/airlines";
import type { FlightData } from "@/lib/flights";

const loadFlightData = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/lib/live-flights", () => ({ loadFlightData }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "https://api.example.test" },
}));

const NOT_LIVE = /live flight times are not shown here/iu;

const LIVE: FlightData = {
  fetchedAt: "2026-12-09T12:00:00Z",
  flights: [
    {
      airline: "",
      airport: "GND",
      board: "arrivals",
      city: "KMIA",
      cityCode: "KMIA",
      flightNumber: "AAL1509",
      scheduled: "9 Dec 08:00",
      sortKey: 1,
      status: "landed",
    },
  ],
};

beforeEach(() => {
  loadFlightData.mockReset();
});

describe("FlightBand", () => {
  it("asks which airline, and shows no flights of its own", async () => {
    loadFlightData.mockRejectedValue(new Error("down"));
    render(<FlightBand />);
    await waitFor(() => expect(loadFlightData).toHaveBeenCalledOnce());
    expect(
      screen.getByRole("combobox", { name: "Your airline" })
    ).toBeInTheDocument();
    expect(screen.getByText(NOT_LIVE)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the movements that the API sends", async () => {
    loadFlightData.mockResolvedValue(LIVE);
    render(<FlightBand />);
    await waitFor(() =>
      expect(screen.getByText("AAL1509")).toBeInTheDocument()
    );
    expect(loadFlightData).toHaveBeenCalledWith("https://api.example.test");
  });
});

describe("FlightsPageContent", () => {
  it("links to every airline when there are no flight times", async () => {
    loadFlightData.mockResolvedValue(null);
    render(<FlightsPageContent />);
    await waitFor(() => expect(loadFlightData).toHaveBeenCalledOnce());
    expect(screen.getByText(NOT_LIVE)).toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
    expect(
      screen.getAllByRole("link").map((link) => link.getAttribute("href"))
    ).toEqual(AIRLINES.map(flightStatusPage));
  });

  it("shows the board when the API has movements", async () => {
    loadFlightData.mockResolvedValue(LIVE);
    render(<FlightsPageContent />);
    expect(await screen.findByText("AAL1509")).toBeInTheDocument();
    expect(screen.queryByText(NOT_LIVE)).not.toBeInTheDocument();
  });
});
