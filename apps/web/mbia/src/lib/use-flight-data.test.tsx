import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { HomeFlightBoard } from "@/components/home-flight-board";
import type { FlightData } from "@/lib/flights";

const loadFlightData = vi.hoisted(() => vi.fn());
vi.mock("@/lib/live-flights", () => ({ loadFlightData }));
vi.mock("@/lib/env", () => ({
  env: { NEXT_PUBLIC_API_URL: "https://api.example.test" },
}));

const SAMPLE_LABEL = /sample schedule, not live flights/iu;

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
  source: "opensky",
};

beforeEach(() => {
  loadFlightData.mockReset();
});

describe("HomeFlightBoard", () => {
  it("shows the labelled sample board first, then the live rows from the API", async () => {
    loadFlightData.mockResolvedValue(LIVE);
    render(<HomeFlightBoard />);
    expect(screen.getByText(SAMPLE_LABEL)).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByText("AAL1509")).toBeInTheDocument()
    );
    expect(screen.queryByText(SAMPLE_LABEL)).not.toBeInTheDocument();
    expect(loadFlightData).toHaveBeenCalledWith("https://api.example.test");
  });

  it("keeps the labelled sample board when the fetch fails", async () => {
    loadFlightData.mockRejectedValue(new Error("down"));
    render(<HomeFlightBoard />);
    await waitFor(() => expect(loadFlightData).toHaveBeenCalledOnce());
    expect(screen.getByText(SAMPLE_LABEL)).toBeInTheDocument();
  });
});
