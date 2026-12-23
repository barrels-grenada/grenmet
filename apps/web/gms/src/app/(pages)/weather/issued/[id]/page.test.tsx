import type { PublicProductDetail } from "@barrelsgd/api-client";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { fetchPublishedProduct } from "@/lib/products";
import IssuedProductPage, { generateMetadata } from "./page";

vi.mock("@/lib/products", () => ({ fetchPublishedProduct: vi.fn() }));
// The monthly register has its own async server component.
vi.mock("@/components/pages/climate-figures", () => ({
  ClimateFigures: () => null,
}));

const id = "11111111-1111-4111-8111-111111111111";
const props = { params: Promise.resolve({ id }) };
const read = vi.mocked(fetchPublishedProduct);
const evening: PublicProductDetail = {
  id,
  kind: "evening",
  revision: 2,
  current: true,
  publishedAt: "2026-12-20T22:04:00Z",
  values: {
    issuedAt: "2026-12-20T18:00",
    validTo: "2026-12-25T07:00",
    summary: "Passing showers.\nClear later.\n\nCool on the hills.",
  },
};

async function show(product: PublicProductDetail) {
  read.mockResolvedValueOnce({ status: "ok", product });
  return render(await IssuedProductPage(props)).container;
}

describe("Issued product", () => {
  it("introduces the forecast once and keeps its paper closed, not its revision", async () => {
    const page = await show(evening);
    expect(page.querySelectorAll("h1")).toHaveLength(1);
    expect(screen.getByText("Evening Forecast").tagName).toBe("H1");
    expect(
      screen.getByText(
        "Issued Sunday 20 December 2026, 6:00 p.m. AST · Valid until Friday 25 December, 7:00 a.m. AST"
      )
    ).toBeVisible();
    expect(screen.getByText("Tonight, Sunday 20 December")).toBeVisible();
    expect(page).toHaveTextContent(
      "Source: Grenada Meteorological Service forecast · Status: Issued by GMS"
    );
    expect(screen.getByText("Download PDF")).toHaveAttribute(
      "href",
      `/weather/issued/${id}/pdf`
    );
    expect(screen.getByText("RSS feed of issued products")).toHaveAttribute(
      "href",
      "/weather/issued/feed.xml"
    );
    const details = page.querySelector("details");
    expect(details).not.toHaveAttribute("open");
    expect(details?.querySelector("summary")).toHaveTextContent(
      "Full forecast paper"
    );
    // A late or corrected forecast shows when it really went out.
    const published = screen.getByText(
      "Published 20 Dec 2026 at 6:04 p.m. AST · Revision 2",
      { exact: false }
    );
    expect(published).toBeVisible();
    expect(details).not.toContainElement(published);
    expect(details?.querySelector(".gm-paper")).toHaveTextContent(
      "Issue date and time (Grenada)"
    );
  });

  it("keeps the warning on an old issue and leaves out a missing validity", async () => {
    await show({
      ...evening,
      current: false,
      values: { issuedAt: "2026-12-20T00:15" },
    });
    expect(screen.getByRole("note")).toHaveTextContent(
      "This product is no longer in force."
    );
    expect(
      screen.getByText("Issued Sunday 20 December 2026, 12:15 a.m. AST")
    ).toBeVisible();
  });

  it.each([
    ["climate-bulletin", "Climate Bulletin"],
    ["marine-forecast", "Marine Forecast"],
  ] as const)("keeps the full %s open", async (kind, title) => {
    const page = await show({
      ...evening,
      kind,
      values: { validTo: "2026-12-25T07:00" },
    });
    expect(screen.getByText(title).tagName).toBe("H1");
    expect(
      screen.getByText("Valid until Friday 25 December 2026, 7:00 a.m. AST")
    ).toBeVisible();
    expect(page.querySelector("details")).toBeNull();
    expect(screen.getByText("Valid until (Grenada)")).toBeVisible();
  });
});

describe("Issued product metadata", () => {
  it("uses the issue date even when publication fell on another date", async () => {
    read.mockResolvedValueOnce({
      status: "ok",
      product: { ...evening, publishedAt: "2026-12-21T05:00:00Z" },
    });
    // The root layout's template adds the name of the site.
    expect((await generateMetadata(props)).title).toBe(
      "Evening Forecast, 20 December 2026"
    );
  });

  it.each(["unavailable", "not-found"] as const)(
    "keeps a neutral title for %s",
    async (status) => {
      read.mockResolvedValueOnce({ status });
      expect((await generateMetadata(props)).title).toBe("Issued product");
    }
  );

  it("keeps a neutral title if the read rejects", async () => {
    read.mockRejectedValueOnce(new Error("Offline"));
    expect((await generateMetadata(props)).title).toBe("Issued product");
  });
});
