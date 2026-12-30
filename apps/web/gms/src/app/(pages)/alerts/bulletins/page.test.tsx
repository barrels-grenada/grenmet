import { act, render, screen } from "@testing-library/react";
import type { ReactElement } from "react";
import { afterEach, expect, it, vi } from "vitest";
import { PublishedProducts } from "@/components/pages/published-products";
import { fetchPublishedProducts } from "@/lib/products";
import { setStoppedClock } from "@/lib/stopped-clock";
import BulletinProductsPage from "./page";

vi.mock("@/lib/products", () => ({ fetchPublishedProducts: vi.fn() }));

const ALL_CLEAR = /none in effect|no (?:alert|warning)s?\b/iu;

afterEach(() => act(() => setStoppedClock(null)));

/** The page with its list, which is an async server component. */
async function renderPage() {
  const parts: ReactElement[] = BulletinProductsPage().props.children;
  const list = parts.find((part) => part.type === PublishedProducts);
  const props = list?.props as Parameters<typeof PublishedProducts>[0];
  render(await PublishedProducts(props));
}

// During a red hurricane warning there is no green alert: every category is empty.
it("speaks of green alerts only when its list is empty, and points to the warnings", async () => {
  vi.mocked(fetchPublishedProducts).mockResolvedValue({
    status: "ok",
    products: [],
  });
  await renderPage();
  expect(screen.getByRole("heading")).toHaveTextContent(
    "No green alert in effect for"
  );
  expect(
    screen.getByText("Tropical Cyclone Bulletin", { exact: false })
  ).toBeVisible();
  expect(document.body.textContent).not.toMatch(ALL_CLEAR);
  expect(
    screen.getByText("Yellow, orange and red warnings are not in this list.", {
      exact: false,
    })
  ).toBeVisible();
  expect(
    screen.getByRole("link", { name: "all alerts and warnings in effect" })
  ).toHaveAttribute("href", "/alerts");
});

it("claims that no green alert is in effect only while the site answers", async () => {
  vi.mocked(fetchPublishedProducts).mockResolvedValue({
    status: "ok",
    products: [],
  });
  await renderPage();
  act(() => setStoppedClock(Date.now()));
  expect(screen.getByRole("heading")).toHaveTextContent(
    "No green alert at the last update for"
  );
});
