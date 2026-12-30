import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { FlightsPageBoard } from "@/components/flights-page-board";

const CARRIACOU_DEPARTURES_RE = /herbert a\. blaize airport.*departures/iu;
const GND_ARRIVALS_RE = /maurice bishop.*arrivals/iu;

const DATA = { flights: [] };

let search = "";
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(search),
}));

describe("FlightsPageBoard", () => {
  beforeEach(() => {
    search = "";
  });

  it("defaults to GND arrivals without query params", () => {
    render(<FlightsPageBoard data={DATA} />);
    expect(
      screen.getByRole("region", { name: GND_ARRIVALS_RE })
    ).toBeInTheDocument();
  });

  it("honours the board and airport deep link", () => {
    search = "board=departures&airport=CRU";
    render(<FlightsPageBoard data={DATA} />);
    expect(
      screen.getByRole("region", { name: CARRIACOU_DEPARTURES_RE })
    ).toBeInTheDocument();
  });

  it("ignores invalid query values", () => {
    search = "board=nope&airport=XXX";
    render(<FlightsPageBoard data={DATA} />);
    expect(
      screen.getByRole("region", { name: GND_ARRIVALS_RE })
    ).toBeInTheDocument();
  });
});
