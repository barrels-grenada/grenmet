import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { AlertsResult } from "@/lib/cap-alerts";

const mocks = vi.hoisted(() => ({ alerts: vi.fn() }));

vi.mock("@/lib/cap", () => ({ fetchActiveAlerts: mocks.alerts }));
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: async () => null }));
vi.mock("@/components/pages/exercise-banner", () => ({
  ExerciseBanner: () => null,
}));
// Async server components, rendered here by their plain parts.
vi.mock("@/components/pages/live-alert-groups", async () => {
  const { AlertGroups } = await import("@/components/pages/alert-groups");
  return { LiveAlertGroups: AlertGroups };
});
vi.mock("@/components/pages/published-products", () => ({
  PublishedProducts: ({
    emptyNotice,
    kinds,
  }: {
    emptyNotice?: string;
    kinds: string[];
  }) => (
    <>
      <p>products: {kinds.join(", ")}</p>
      <p>when empty: {emptyNotice}</p>
    </>
  ),
}));

import SmallCraftPage from "./page";

const DENIAL = /no (?:marine|small craft) (?:alert|warning)/iu;

const GALE: AlertsResult = {
  activeCount: 1,
  groups: [
    {
      name: "Wind",
      alerts: [
        {
          areas: [],
          event: "Gale Warning",
          expires: null,
          headline: "Gale-force winds over the channel",
          identifier: "made-up",
          severity: "Severe",
          status: "Actual",
        },
      ],
    },
  ],
  status: "ok",
};

it("denies no warning while a gale warning stands under Wind", async () => {
  mocks.alerts.mockResolvedValue(GALE);
  render(await SmallCraftPage());
  expect(
    screen.getByText("No warnings are listed under this category.")
  ).toBeVisible();
  expect(
    screen.getByText("Other warnings in effect:", { exact: false })
  ).toHaveTextContent("Gale Warning");
  expect(
    screen.getByRole("link", { name: "See all warnings in effect" })
  ).toHaveAttribute("href", "/alerts");
  expect(screen.queryByText(DENIAL)).toBeNull();
});

it("says where the other marine warnings stand while none is in effect", async () => {
  mocks.alerts.mockResolvedValue({ activeCount: 0, groups: [], status: "ok" });
  render(await SmallCraftPage());
  expect(
    screen.getByText("No small craft warning is in effect.", { exact: false })
  ).toHaveTextContent(
    "Gale, storm and coastal warnings are listed with all alerts and warnings in effect."
  );
  expect(
    screen.getByRole("link", { name: "all alerts and warnings in effect" })
  ).toHaveAttribute("href", "/alerts");
});

it("also shows the green marine alert", async () => {
  mocks.alerts.mockResolvedValue({ activeCount: 0, groups: [], status: "ok" });
  render(await SmallCraftPage());
  expect(screen.getByText("products: marine")).toBeVisible();
  // The warnings stand above this list, so its empty line speaks of green alerts only.
  expect(
    screen.getByText("when empty: No green marine alert is in effect.")
  ).toBeVisible();
});
