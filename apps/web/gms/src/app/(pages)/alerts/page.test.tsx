import { text } from "node:stream/consumers";
import type { ReactNode } from "react";
import { prerenderToNodeStream } from "react-dom/static";
import { beforeEach, expect, it, vi } from "vitest";
import type { AlertsResult } from "@/lib/cap-alerts";

const mocks = vi.hoisted(() => ({ alerts: vi.fn() }));

vi.mock("@/lib/cap", async () => ({
  ...(await vi.importActual<typeof import("@/lib/cap-alerts")>(
    "@/lib/cap-alerts"
  )),
  fetchActiveAlerts: mocks.alerts,
  fetchPastAlerts: async () => [],
}));
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: async () => null }));
vi.mock("@/lib/green-status", () => ({
  fetchGreenAlerts: async () => ({
    complete: true,
    information: [],
    items: [],
    other: 0,
    status: "ok",
  }),
}));

import WarningsPage from "./page";

const DRILL: AlertsResult = {
  // The API counts real warnings only, so a drill alone counts zero.
  activeCount: 0,
  groups: [
    {
      alerts: [
        {
          areas: [],
          event: "Tsunami Warning",
          expires: null,
          headline: "Made-up tsunami for the drill",
          identifier: "made-up",
          severity: "Extreme",
          status: "Exercise",
        },
      ],
      name: "Tsunami",
    },
  ],
  status: "ok",
};

/** The whole page as the server sends it, with every part that streams in later. */
async function wholePage(page: ReactNode): Promise<string> {
  const { prelude } = await prerenderToNodeStream(page);
  document.body.innerHTML = await text(prelude);
  return document.body.textContent ?? "";
}

beforeEach(() => {
  mocks.alerts.mockReset();
});

it("shows the messages of a drill below the banner that speaks of them", async () => {
  mocks.alerts.mockResolvedValue(DRILL);
  const page = await wholePage(<WarningsPage />);
  expect(page).toContain("Exercise — this is a drill");
  expect(page).toContain("Exercise: not a live warning");
  expect(page).toContain("Made-up tsunami for the drill");
  expect(page).not.toContain("Warnings and watches:none in effect");
});

it("says once that nothing is in effect when nothing at all is listed", async () => {
  mocks.alerts.mockResolvedValue({ activeCount: 0, groups: [], status: "ok" });
  const page = await wholePage(<WarningsPage />);
  expect(page).toContain("Warnings and watches:none in effect");
  expect(page).not.toContain("this is a drill");
});
