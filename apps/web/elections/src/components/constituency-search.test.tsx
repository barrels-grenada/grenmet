import { fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { SearchEntry } from "@/data/search";
import { ConstituencySearch } from "./constituency-search";

vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));

const NO_MATCH = /No constituency matches/u;
const NOT_LOADED = /search could not load/u;
const GOUYAVE = /Gouyave/u;
const ENTRY: SearchEntry = {
  href: "/constituencies/st-john",
  kind: "place",
  label: "Gouyave",
  match: "gouyave",
  note: "St. John",
};

const fetchIndex = vi.fn();

beforeEach(() => {
  fetchIndex.mockReset();
  vi.stubGlobal("fetch", fetchIndex);
});

afterEach(() => {
  vi.unstubAllGlobals();
});

function type(value: string) {
  const field = screen.getByRole("combobox");
  fireEvent.focus(field);
  fireEvent.change(field, { target: { value } });
}

describe("ConstituencySearch", () => {
  it("says that the search did not load, then finds the place on the next letter", async () => {
    fetchIndex.mockRejectedValueOnce(new TypeError("Failed"));
    render(<ConstituencySearch />);
    type("gou");

    expect(await screen.findByText(NOT_LOADED)).toBeInTheDocument();
    expect(screen.queryByText(NO_MATCH)).toBeNull();

    fetchIndex.mockResolvedValue(Response.json([ENTRY]));
    type("gouy");
    expect(await screen.findByText(GOUYAVE)).toBeInTheDocument();
    expect(screen.queryByText(NOT_LOADED)).toBeNull();
  });

  it("says that nothing matches only when the search did load", async () => {
    fetchIndex.mockResolvedValue(Response.json([ENTRY]));
    render(<ConstituencySearch />);
    type("zzz");
    expect(await screen.findByText(NO_MATCH)).toBeInTheDocument();
  });
});
