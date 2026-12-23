import { render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import { deskAlert } from "@/test/desk-alert.fixture";
import { staffGate } from "@/test/desk-gate.fixture";

const gate = vi.hoisted(() => ({ requireDeskGate: vi.fn() }));
const api = vi.hoisted(() => ({
  getAlert: vi.fn(),
  getCatalogs: vi.fn(),
  getGmsCatalogue: vi.fn(),
}));
vi.mock("@/lib/desk/gate", () => gate);
vi.mock("@/lib/desk/api", () => api);
vi.mock("@/lib/env", () => ({
  env: { GMS_SITE_URL: "https://weather.staging.example.test" },
}));
vi.mock("@/lib/event-icons", () => ({ fetchEventIcons: async () => null }));
vi.mock("@/lib/report-error", () => ({ reportError: vi.fn() }));
vi.mock("@/components/desk/alert-editor", () => ({
  AlertEditor: () => <p>The editor</p>,
}));
vi.mock("@/components/desk/gms-catalogue", () => ({
  GmsCatalogueProvider: ({ children }: { children: React.ReactNode }) =>
    children,
}));

import EditDraftPage from "./page";

const COPY = /This is a copy with a new number/u;

function page(query: { copy?: string | string[] }) {
  return EditDraftPage({
    params: Promise.resolve({ id: deskAlert().id }),
    searchParams: Promise.resolve(query),
  });
}

beforeEach(() => {
  gate.requireDeskGate.mockResolvedValue(staffGate({ edit: true }));
  api.getAlert.mockResolvedValue(deskAlert({ status: "Draft" }));
});

it("says above the editor that a draft is a copy, right after copying", async () => {
  render(await page({ copy: "1" }));
  expect(screen.getByText(COPY)).toBeVisible();
  expect(screen.getByText("The editor")).toBeVisible();
});

it.each([{}, { copy: "2" }, { copy: ["1", "1"] }])(
  "says nothing of a copy for %o",
  async (query) => {
    render(await page(query));
    expect(screen.queryByText(COPY)).toBeNull();
    expect(screen.getByText("The editor")).toBeVisible();
  }
);
