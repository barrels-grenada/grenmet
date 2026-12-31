import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { gmsCatalogueFixture } from "@/test/cap-gms-catalogue.fixture";
import { deskAlert } from "@/test/desk-alert.fixture";
import { staffGate } from "@/test/desk-gate.fixture";

vi.mock("next/navigation", () => ({
  notFound: vi.fn(),
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("@/components/desk/area-picker", () => ({ AreaPicker: () => null }));
vi.mock("@/lib/env", () => ({
  env: {
    GMS_SITE_URL: "https://weather.staging.example.test",
    NEXT_PUBLIC_SENTRY_ENVIRONMENT: "staging",
  },
}));
vi.mock("@/lib/event-icons", () => ({
  fetchEventIcons: () => Promise.resolve(null),
}));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/lib/desk/gate", () => ({
  requireDeskGate: () => Promise.resolve(staffGate()),
}));
vi.mock("@/lib/desk/api", () => ({
  getAlert: () => Promise.resolve(deskAlert()),
  getCatalogs: () =>
    Promise.resolve({
      languages: ["en"],
      message_types: ["Alert", "Update", "Cancel"],
      scopes: ["Public"],
      statuses: ["Actual", "Exercise"],
    }),
  getGmsCatalogue: () => Promise.resolve(gmsCatalogueFixture),
  getSettings: () => Promise.resolve(null),
}));

import EditDraftPage from "../alerts/[id]/edit/page";
import NewWarningPage from "./page";

it.each([
  ["a new warning", () => NewWarningPage()],
  [
    "a draft",
    () =>
      EditDraftPage({
        params: Promise.resolve({ id: deskAlert().id }),
        searchParams: Promise.resolve({}),
      }),
  ],
])(
  "heads the public preview of %s with the weather site of this environment",
  async (_what, page) => {
    render(await page());
    expect(screen.getByText("Public preview").nextSibling).toHaveTextContent(
      "weather.staging.example.test"
    );
  }
);
