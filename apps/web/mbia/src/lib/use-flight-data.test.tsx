import { render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlightBand } from "@/components/flight-band";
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

describe("FlightBand", () => {
  it("asks which airline, and never shows the sample board", async () => {
    loadFlightData.mockRejectedValue(new Error("down"));
    render(<FlightBand />);
    await waitFor(() => expect(loadFlightData).toHaveBeenCalledOnce());
    expect(
      screen.getByRole("combobox", { name: "Your airline" })
    ).toBeInTheDocument();
    expect(screen.queryByText(SAMPLE_LABEL)).not.toBeInTheDocument();
    expect(screen.queryByRole("table")).not.toBeInTheDocument();
  });

  it("shows the movements that the API sends", async () => {
    loadFlightData.mockResolvedValue(LIVE);
    render(<FlightBand />);
    await waitFor(() =>
      expect(screen.getByText("AAL1509")).toBeInTheDocument()
    );
    expect(screen.queryByText(SAMPLE_LABEL)).not.toBeInTheDocument();
    expect(loadFlightData).toHaveBeenCalledWith("https://api.example.test");
  });
});
