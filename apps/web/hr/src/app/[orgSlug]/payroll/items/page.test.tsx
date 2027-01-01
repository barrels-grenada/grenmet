import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { loadPayItems } from "@/lib/hr-payroll-setup";
import PayItemsPage from "./page";

vi.mock("next/headers", () => ({ headers: async () => new Headers() }));
vi.mock("@/lib/session", () => ({
  requireSession: vi.fn(async () => ({ accessToken: "tok-1", userId: "me" })),
}));
vi.mock("@/lib/hr-organisations", () => ({
  loadMyOrganisations: vi.fn(async () => ({
    ok: true,
    organisations: [{ id: "o1", name: "Airports", scope: "ALL", slug: "gaa" }],
  })),
}));
vi.mock("@/lib/hr-payroll-setup", () => ({ loadPayItems: vi.fn() }));

const params = { params: Promise.resolve({ orgSlug: "gaa" }) };

it("lists what payroll counts, with its state", async () => {
  vi.mocked(loadPayItems).mockResolvedValue({
    data: {
      data: [
        {
          code: "NIGHT",
          effective_from: "2026-01-01",
          effective_to: null,
          id: "i1",
          is_active: false,
          method: "TIME_WINDOW",
          name: "Night duty",
          rule_state: "PROVISIONAL",
          source_reference: "Handbook 4",
          unit: "HOURS",
        },
      ],
    },
    ok: true,
  } as never);
  render(await PayItemsPage(params));
  const item = screen.getByText("Night duty").closest("li");
  expect(item).toHaveTextContent("Provisional");
  expect(item).toHaveTextContent(
    "Hours, from hours between set times, no longer used"
  );
  expect(item).toHaveTextContent("NIGHT · From 1 January 2026 · Handbook 4");
});

it("says so when they cannot be read", async () => {
  vi.mocked(loadPayItems).mockResolvedValue({
    ok: false,
    reason: "unavailable",
  });
  render(await PayItemsPage(params));
  expect(screen.getByRole("alert")).toHaveTextContent(
    "We could not load pay items"
  );
});
