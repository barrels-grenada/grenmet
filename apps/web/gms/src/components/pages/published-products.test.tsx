import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { fetchPublishedProducts } from "@/lib/products";
import { PublishedProducts } from "./published-products";

vi.mock("@/lib/products", () => ({
  fetchPublishedProducts: vi.fn(),
}));

const NOTICE = "No marine forecast or marine bulletin has been published yet.";

describe("grouped empty categories", () => {
  it("names all empty kinds under one heading", async () => {
    vi.mocked(fetchPublishedProducts).mockResolvedValue({
      status: "ok",
      products: [],
    });
    render(
      await PublishedProducts({
        emptyHeading: "No current issue",
        kinds: ["morning", "marine"],
      })
    );
    expect(screen.getByRole("heading")).toHaveTextContent("No current issue");
    expect(
      screen.getByText("Morning Forecast and Marine / Small Craft Bulletin.")
    ).toBeVisible();
  });

  it("shows issues first and names only the missing kinds at the end", async () => {
    vi.mocked(fetchPublishedProducts).mockResolvedValue({
      status: "ok",
      products: [
        {
          id: "1",
          kind: "wind",
          revision: 1,
          publishedAt: "2026-11-01T16:00:00Z",
          values: { issuedAt: "2026-11-01T12:00" },
        },
      ],
    });
    render(
      await PublishedProducts({
        emptyHeading: "No green alert in effect for",
        kinds: ["heat", "wind", "tsunami"],
      })
    );
    expect(screen.getAllByRole("heading").map((h) => h.textContent)).toEqual([
      "Wind Bulletin",
      "No green alert in effect for",
    ]);
    expect(screen.getByRole("link")).toHaveAttribute(
      "href",
      "/weather/issued/1"
    );
    expect(
      screen.getByText("Heat Bulletin and Tsunami Bulletin.")
    ).toBeVisible();
  });

  it("never reports empty kinds when the feed is unreadable", async () => {
    vi.mocked(fetchPublishedProducts).mockResolvedValue({
      status: "unavailable",
      products: [],
    });
    render(
      await PublishedProducts({
        emptyHeading: "No green alert in effect for",
        kinds: ["heat", "wind"],
      })
    );
    expect(screen.getByRole("status")).toHaveTextContent("cannot be retrieved");
    expect(screen.queryByRole("heading")).toBeNull();
    expect(screen.queryByText("Heat Bulletin", { exact: false })).toBeNull();
  });
});

describe("<PublishedProducts> with no products", () => {
  beforeEach(() => {
    vi.mocked(fetchPublishedProducts).mockResolvedValue({
      status: "ok",
      products: [],
    });
  });

  it("shows the one empty message once when a page lists several categories", async () => {
    render(
      await PublishedProducts({
        emptyNotice: NOTICE,
        kinds: ["marine-forecast", "marine"],
      })
    );
    expect(screen.getAllByText(NOTICE)).toHaveLength(1);
    expect(
      screen.queryByText(
        "No current published product is available in this category."
      )
    ).toBeNull();
  });

  it("keeps a line under each category when no empty message is given", async () => {
    render(await PublishedProducts({ kinds: ["marine-forecast", "marine"] }));
    expect(
      screen.getAllByText(
        "No current published product is available in this category."
      )
    ).toHaveLength(2);
  });
});
