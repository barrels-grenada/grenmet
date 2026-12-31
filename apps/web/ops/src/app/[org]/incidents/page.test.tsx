import { render, screen, within } from "@testing-library/react";
import type { ReactNode } from "react";
import { expect, it, vi } from "vitest";

vi.mock("next/navigation", () => ({ notFound: vi.fn(), redirect: vi.fn() }));
vi.mock("@/components/shell", () => ({
  Shell: ({ children }: { children: ReactNode }) => <main>{children}</main>,
}));
vi.mock("@/lib/safety/load", () => ({ hasSafety: () => false }));
vi.mock("@/lib/session", () => ({
  requireSession: () =>
    Promise.resolve({ accessToken: "tok", email: "a@example.com" }),
}));
vi.mock("@/lib/actions", () => ({
  loadIncidentList: () =>
    Promise.resolve({
      kind: "ok",
      organisationName: "Example Airport",
      page: { count: 0, data: [] },
    }),
}));

import IncidentsPage from "./page";

it("shows one page heading in the main area when there are no incidents", async () => {
  render(
    await IncidentsPage({
      params: Promise.resolve({ org: "gaa" }),
      searchParams: Promise.resolve({}),
    })
  );
  const main = within(screen.getByRole("main"));
  const headings = main.getAllByRole("heading", { level: 1 });
  expect(headings).toHaveLength(1);
  expect(headings[0]).toHaveTextContent("Incidents");
  expect(main.getByText("No open incidents.")).toBeVisible();
});
